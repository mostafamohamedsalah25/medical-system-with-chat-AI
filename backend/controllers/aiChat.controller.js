import wrapAsync from "../middleware/asyncHandler.js";
import ChatConversation from "../models/ChatConversation.model.js";
import ChatMessage from "../models/ChatMessage.model.js";

// @desc    Generate a response from OpenAI via SSE
// @route   POST /api/ai-chat
// @access  Private
export const generateResponse = wrapAsync(async (req, res) => {
  const { input, model, conversation_id } = req.body;
  const apiKey = process.env.OPENAI_API_KEY;

  if (!input?.trim()) {
    return res.status(400).json({ message: "Input is required." });
  }
  if (!apiKey) {
    return res.status(500).json({ message: "OPENAI_API_KEY is not configured on the server." });
  }

  const selectedModel = model || "gpt-4o-mini";

  // ── Resolve or create the local conversation record ──────────────────
  let localConv;
  if (conversation_id) {
    localConv = await ChatConversation.findById(conversation_id);
    if (!localConv) {
      return res.status(404).json({ message: "Conversation not found." });
    }
    if (localConv.user_id.toString() !== req.user.id.toString()) {
      return res.status(403).json({ message: "Not authorized." });
    }
  } else {
    // Attempt to register a conversation with OpenAI so history is maintained
    let openAiConvId = null;
    try {
      const convRes = await fetch("https://api.openai.com/v1/conversations", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (convRes.ok) {
        const convData = await convRes.json();
        openAiConvId = convData.id ?? null;
      }
    } catch (e) {
      // Non-fatal — history will be stateless if this fails
      console.warn("[AiChat] Failed to register OpenAI conversation:", e.message);
    }

    localConv = await ChatConversation.create({
      user_id: req.user.id,
      openai_conv_id: openAiConvId,
    });
  }

  // ── SSE headers ────────────────────────────────────────────────────────
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // Disable Nginx proxy buffering if present
  res.flushHeaders?.(); // Flush immediately so the client knows the stream started

  // Inform the client of the local conversation ID before the first delta
  res.write(`data: ${JSON.stringify({ type: "init", conversation_id: localConv._id })}\n\n`);

  // ── Build OpenAI payload ───────────────────────────────────────────────
  const payload = {
    model: selectedModel,
    input,
    stream: true,
  };

  if (localConv.openai_conv_id) {
    payload.conversation = localConv.openai_conv_id;
  }

  // ── Track whether client disconnected mid-stream ───────────────────────
  let clientGone = false;
  req.on("close", () => { clientGone = true; });

  let reader;
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
    });

    // ── Non-2xx → forward structured error to the client ──────────────────
    if (!response.ok) {
      const errText = await response.text();
      let cleanError = errText;
      try {
        const parsed = JSON.parse(errText);
        cleanError = parsed?.error?.message ?? errText;
      } catch {}

      if (!clientGone) {
        res.write(`data: ${JSON.stringify({ type: "error", error: cleanError })}\n\n`);
      }
      res.end();
      return;
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");

    let fullAssistantContent = "";
    let buffer = "";

    // ── Stream processing loop ─────────────────────────────────────────────
    while (true) {
      if (clientGone) break; // Stop processing if the client disconnected

      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop(); // Retain the last (potentially incomplete) line

      for (const line of lines) {
        if (clientGone) break;

        const trimmedLine = line.trim();
        if (!trimmedLine) continue;

        if (trimmedLine.startsWith("data: ")) {
          const dataStr = trimmedLine.substring(6);

          if (dataStr === "[DONE]") {
            if (!clientGone) res.write("data: [DONE]\n\n");
            continue;
          }

          try {
            const dataObj = JSON.parse(dataStr);

            // ── Text delta ────────────────────────────────────────────────
            if (dataObj.type === "response.output_text.delta" && dataObj.delta) {
              fullAssistantContent += dataObj.delta;
              if (!clientGone) {
                res.write(`data: ${JSON.stringify({ type: "delta", text: dataObj.delta })}\n\n`);
              }
            }

            // ── Capture dynamic conversation ID if OpenAI provides one ────
            if (dataObj.conversation_id && !localConv.openai_conv_id) {
              localConv.openai_conv_id = dataObj.conversation_id;
              // Fire-and-forget update — don't block the stream
              localConv.save().catch((e) => console.warn("[AiChat] Conv save error:", e.message));
            }
          } catch {
            // Silently skip malformed JSON chunks — handled by the buffer above
          }
        }
      }
    }

    // ── Persist messages to MongoDB (only if we received content) ─────────
    // Use Promise.all so both inserts race rather than chaining
    if (fullAssistantContent) {
      await Promise.all([
        ChatMessage.create({
          conversation_id: localConv._id,
          role: "user",
          content: input,
        }),
        ChatMessage.create({
          conversation_id: localConv._id,
          role: "assistant",
          content: fullAssistantContent,
        }),
      ]);
    } else if (!clientGone) {
      // If the model returned no content (rare), still persist the user message
      await ChatMessage.create({
        conversation_id: localConv._id,
        role: "user",
        content: input,
      });
    }

    if (!clientGone) res.end();
  } catch (err) {
    console.error("[AiChat] Stream error:", err);
    // Cancel the upstream reader to avoid leaking the connection
    try { if (reader) await reader.cancel(); } catch {}
    if (!clientGone) {
      res.write(`data: ${JSON.stringify({ type: "error", error: err.message })}\n\n`);
      res.end();
    }
  }
});

// @desc    Get all conversations + messages for the active user
// @route   GET /api/ai-chat/history
// @access  Private
export const getChatHistory = wrapAsync(async (req, res) => {
  // Index on user_id is already defined in the model — this is efficient
  const convs = await ChatConversation.find({ user_id: req.user.id })
    .sort({ updatedAt: -1 })
    .lean();

  // Batch-fetch messages for all conversations in parallel
  const messagesPerConv = await Promise.all(
    convs.map((conv) =>
      ChatMessage.find({ conversation_id: conv._id })
        .sort({ createdAt: 1 })
        .lean()
    )
  );

  const conversationsWithMessages = convs.map((conv, i) => ({
    ...conv,
    messages: messagesPerConv[i],
  }));

  res.json({ conversations: conversationsWithMessages });
});

// @desc    Clear all chat history for the active user
// @route   DELETE /api/ai-chat/history
// @access  Private
export const clearChatHistory = wrapAsync(async (req, res) => {
  const convs = await ChatConversation.find({ user_id: req.user.id })
    .select("_id")
    .lean();
  const convIds = convs.map((c) => c._id);

  // Run both deletes in parallel
  await Promise.all([
    ChatMessage.deleteMany({ conversation_id: { $in: convIds } }),
    ChatConversation.deleteMany({ user_id: req.user.id }),
  ]);

  res.json({ message: "Chat history cleared successfully." });
});

// @desc    Edit a user message AND truncate all subsequent messages in the conversation.
//          The frontend will then call DELETE on this same message and re-send
//          via handleSend() to create a clean branch.
// @route   PUT /api/ai-chat/message/:id
// @access  Private
export const editMessage = wrapAsync(async (req, res) => {
  const { id } = req.params;
  const { content } = req.body;

  if (!content?.trim()) {
    return res.status(400).json({ message: "Content is required." });
  }

  // Populate the conversation so we can check ownership
  const message = await ChatMessage.findById(id).populate("conversation_id");
  if (!message) {
    return res.status(404).json({ message: "Message not found." });
  }
  if (message.conversation_id.user_id.toString() !== req.user.id.toString()) {
    return res.status(403).json({ message: "Not authorized." });
  }

  // Update the content
  message.content = content;
  await message.save();

  // Delete all messages that came STRICTLY AFTER this one in the conversation.
  // The message itself is intentionally left in place — the client will call
  // DELETE on it separately so handleSend() can create a clean new entry.
  await ChatMessage.deleteMany({
    conversation_id: message.conversation_id._id,
    createdAt: { $gt: message.createdAt },
  });

  res.json({ message: "Message updated and history truncated.", updatedMessage: message });
});

// @desc    Delete a single message
// @route   DELETE /api/ai-chat/message/:id
// @access  Private
export const deleteMessage = wrapAsync(async (req, res) => {
  const { id } = req.params;

  const message = await ChatMessage.findById(id).populate("conversation_id");
  if (!message) {
    return res.status(404).json({ message: "Message not found." });
  }
  if (message.conversation_id.user_id.toString() !== req.user.id.toString()) {
    return res.status(403).json({ message: "Not authorized." });
  }

  await ChatMessage.findByIdAndDelete(id);

  res.json({ message: "Message deleted successfully." });
});