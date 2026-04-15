import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Box,
  Drawer,
  List,
  ListItem,
  ListItemButton,
  ListItemText,
  IconButton,
  Typography,
  Select,
  MenuItem,
  TextField,
  Button,
  Paper,
  CircularProgress,
  Tooltip,
  alpha,
  useTheme,
} from "@mui/material";
import {
  Menu as MenuIcon,
  Send as SendIcon,
  MessageSquare,
  Trash2,
  Edit2,
  RefreshCw,
  Bot,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import toast from "react-hot-toast";
import { aiChatApi } from "../../api/aiChatApi";
import { useSelector } from "react-redux";

const DRAWER_WIDTH = 300;

/* ─── Tiny markdown-ish renderer (bold + code) ─────────────────────────── */
const renderContent = (text) => {
  if (!text) return null;
  // Split on code blocks first, then handle bold inline
  const segments = text.split(/(```[\s\S]*?```|`[^`]+`)/g);
  return segments.map((seg, i) => {
    if (seg.startsWith("```")) {
      const code = seg.replace(/^```[\w]*\n?/, "").replace(/```$/, "");
      return (
        <Box
          key={i}
          component="pre"
          sx={{
            bgcolor: "rgba(0,0,0,0.06)",
            borderRadius: "10px",
            p: 1.5,
            my: 1,
            fontSize: "13px",
            overflowX: "auto",
            fontFamily: "monospace",
            border: "1px solid rgba(0,0,0,0.08)",
          }}
        >
          {code}
        </Box>
      );
    }
    if (seg.startsWith("`")) {
      return (
        <Box
          key={i}
          component="code"
          sx={{ bgcolor: "rgba(0,0,0,0.07)", px: 0.7, py: 0.2, borderRadius: "5px", fontSize: "13px", fontFamily: "monospace" }}
        >
          {seg.replace(/`/g, "")}
        </Box>
      );
    }
    // Bold **text**
    const boldParts = seg.split(/(\*\*[^*]+\*\*)/g);
    return (
      <React.Fragment key={i}>
        {boldParts.map((part, j) =>
          part.startsWith("**") ? (
            <strong key={j}>{part.replace(/\*\*/g, "")}</strong>
          ) : (
            <React.Fragment key={j}>{part}</React.Fragment>
          )
        )}
      </React.Fragment>
    );
  });
};

const AiChat = () => {
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";

  const [history, setHistory] = useState([]);
  const [activeConversationId, setActiveConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [model, setModel] = useState("gpt-4o-mini");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [isStreaming, setIsStreaming] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState(null);
  const [editInput, setEditInput] = useState("");

  const messagesEndRef = useRef(null);
  const messagesBoxRef = useRef(null);
  const isStreamingRef = useRef(false);
  const user = useSelector((state) => state.auth?.user);

  /* ─── Keep ref in sync so callbacks don't capture stale state ─── */
  isStreamingRef.current = isStreaming;

  useEffect(() => {
    fetchHistory();
  }, []);

  /* ─── Auto-scroll: instant during stream, smooth otherwise ─────── */
  const scrollToBottom = useCallback((instant = false) => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({
        behavior: instant ? "auto" : "smooth",
        block: "end",
      });
    }
  }, []);

  useEffect(() => {
    scrollToBottom(isStreaming);
  }, [messages, isStreaming, scrollToBottom]);

  const fetchHistory = async () => {
    try {
      const data = await aiChatApi.getHistory();
      setHistory(data.conversations || []);
    } catch {
      toast.error("Failed to load chat history");
    }
  };

  const startNewChat = () => {
    setActiveConversationId(null);
    setMessages([]);
    setInput("");
    setEditingMessageId(null);
  };

  const selectConversation = (conv) => {
    setActiveConversationId(conv._id);
    setMessages(conv.messages || []);
    setEditingMessageId(null);
    if (window.innerWidth < 900) setDrawerOpen(false);
  };

  const handleClearHistory = async () => {
    if (!window.confirm("Are you sure you want to clear all chat history?")) return;
    try {
      await aiChatApi.clearHistory();
      setHistory([]);
      startNewChat();
      toast.success("History cleared");
    } catch {
      toast.error("Failed to clear history");
    }
  };

  /* ──────────────────────────────────────────────────────────────────
   * Core Send — handles fresh sends, retries, and fallback model swaps
   * ─────────────────────────────────────────────────────────────── */
  const handleSend = useCallback(
    async (customInput = null, overrideModel = null) => {
      const textToSend = customInput !== null ? customInput : input;
      if (!textToSend.trim() || isStreamingRef.current) return;

      setInput("");
      setIsStreaming(true);
      isStreamingRef.current = true;

      const tempUserMsg = {
        _id: `temp_user_${Date.now()}`,
        role: "user",
        content: textToSend,
      };
      const tempAiMsg = {
        _id: `temp_ai_${Date.now()}`,
        role: "assistant",
        content: "",
      };

      setMessages((prev) => [...prev, tempUserMsg, tempAiMsg]);

      let activeConvId = activeConversationId;
      let streamText = "";
      const selectedModel = overrideModel || model;
      let isErrorEncountered = false;

      try {
        await aiChatApi.streamChat(
          { input: textToSend, model: selectedModel, conversation_id: activeConvId },

          /* onChunk */
          (chunk) => {
            if (chunk.type === "init") {
              activeConvId = chunk.conversation_id;
              setActiveConversationId(activeConvId);
            } else if (chunk.type === "delta") {
              streamText += chunk.text;
              setMessages((prev) => {
                const next = [...prev];
                const lastIdx = next.length - 1;
                if (next[lastIdx]?.role === "assistant") {
                  next[lastIdx] = { ...next[lastIdx], content: streamText };
                }
                return next;
              });
            } else if (chunk.type === "error") {
              isErrorEncountered = true;
              setIsStreaming(false);
              isStreamingRef.current = false;

              const errLower = String(chunk.error).toLowerCase();
              const isAccessError =
                errLower.includes("403") ||
                errLower.includes("400") ||
                errLower.includes("model_not_found") ||
                errLower.includes("does not have access");

              // Remove the broken temp bubbles
              setMessages((prev) =>
                prev.filter((m) => m._id !== tempAiMsg._id && m._id !== tempUserMsg._id)
              );

              if (isAccessError && selectedModel !== "gpt-4o-mini") {
                setModel("gpt-4o-mini");
                toast("⚡ Falling back to GPT-4o Mini due to API restrictions. Retrying…", { icon: "⚡" });
                setTimeout(() => handleSend(textToSend, "gpt-4o-mini"), 400);
              } else {
                toast.error(`AI Error: ${chunk.error || "Unable to generate response."}`);
              }
            }
          },

          /* onDone */
          async () => {
            if (isErrorEncountered) return;
            setIsStreaming(false);
            isStreamingRef.current = false;

            // Refresh history sidebar + replace temp messages with DB-persisted ones
            try {
              const freshData = await aiChatApi.getHistory();
              setHistory(freshData.conversations || []);
              if (activeConvId) {
                const updatedConv = freshData.conversations.find((c) => c._id === activeConvId);
                if (updatedConv) setMessages(updatedConv.messages);
              }
            } catch {
              /* Non-critical — temp messages are still visible */
            }
          },

          /* onError */
          (err) => {
            if (isErrorEncountered) return;
            isErrorEncountered = true;
            setIsStreaming(false);
            isStreamingRef.current = false;

            const errLower = String(err).toLowerCase();
            const isAccessError =
              errLower.includes("403") ||
              errLower.includes("400") ||
              errLower.includes("not found") ||
              errLower.includes("access");

            setMessages((prev) =>
              prev.filter((m) => m._id !== tempAiMsg._id && m._id !== tempUserMsg._id)
            );

            if (isAccessError && selectedModel !== "gpt-4o-mini") {
              setModel("gpt-4o-mini");
              toast("⚡ Falling back to GPT-4o Mini due to API restrictions. Retrying…", { icon: "⚡" });
              setTimeout(() => handleSend(textToSend, "gpt-4o-mini"), 400);
            } else {
              toast.error("Network Error: Could not reach the AI service.");
            }
          }
        );
      } catch (err) {
        setIsStreaming(false);
        isStreamingRef.current = false;
        setMessages((prev) => prev.filter((m) => m._id !== tempAiMsg._id));
        toast.error("Unexpected error. Please try again.");
      }
    },
    [input, activeConversationId, model]
  );

  /* ─── Delete ───────────────────────────────────────────────────── */
  const handleDeleteMessage = async (id) => {
    if (String(id).startsWith("temp_")) {
      setMessages((prev) => prev.filter((m) => m._id !== id));
      return;
    }
    try {
      await aiChatApi.deleteMessage(id);
      setMessages((prev) => prev.filter((m) => m._id !== id));
      toast.success("Message deleted");
    } catch {
      toast.error("Failed to delete message");
    }
  };

  /* ─── Edit init ────────────────────────────────────────────────── */
  const handleEditInit = (msg) => {
    setEditingMessageId(msg._id);
    setEditInput(msg.content);
  };

  /* ─── Edit save & branch ───────────────────────────────────────────
   * Flow:
   *   1. PUT editMessage  → backend UPDATES content + DELETES all msgs after it
   *   2. DELETE the edited msg itself from DB (handleSend will re-create it)
   *   3. Slice local state to remove edited msg + everything after
   *   4. handleSend(editInput) — creates new user msg + streams new AI response
   */
  const handleSaveEdit = async () => {
    if (!editInput.trim() || isStreamingRef.current) return;

    const editedIdx = messages.findIndex((m) => m._id === editingMessageId);
    if (editedIdx === -1) return;

    // Temp messages can't be persisted — just re-send locally
    const isTempMsg = String(editingMessageId).startsWith("temp_");

    try {
      if (!isTempMsg) {
        // Step 1: truncate subsequent messages in DB (content update is a side-effect)
        await aiChatApi.editMessage(editingMessageId, editInput);
        // Step 2: delete the edited message itself so handleSend recreates it cleanly
        await aiChatApi.deleteMessage(editingMessageId);
      }

      // Step 3: prune local state from the edited message onward
      setMessages((prev) => prev.slice(0, editedIdx));
      setEditingMessageId(null);

      // Step 4: re-send with a short tick to let state flush
      setTimeout(() => handleSend(editInput), 100);
    } catch {
      toast.error("Failed to edit message. Please try again.");
    }
  };

  /* ─── Regenerate ────────────────────────────────────────────────────
   * Strategy:
   *   1. Find last user message (searching from end)
   *   2. Collect it + all subsequent messages
   *   3. Delete them all from DB in parallel
   *   4. Slice local state accordingly
   *   5. handleSend(lastUserContent) to stream a fresh AI response
   */
  const handleRegenerate = async () => {
    if (isStreamingRef.current || messages.length === 0) return;

    const reversed = [...messages].reverse();
    const lastUserMsg = reversed.find((m) => m.role === "user");
    if (!lastUserMsg) return;

    const lastUserIdx = messages.findIndex((m) => m._id === lastUserMsg._id);
    const toDelete = messages.slice(lastUserIdx);

    try {
      await Promise.all(
        toDelete
          .filter((m) => !String(m._id).startsWith("temp_"))
          .map((m) => aiChatApi.deleteMessage(m._id).catch(() => {}))
      );

      setMessages((prev) => prev.slice(0, lastUserIdx));
      setTimeout(() => handleSend(lastUserMsg.content), 100);
    } catch {
      toast.error("Failed to regenerate response");
    }
  };

  /* ──────────────────────────────────────────────────────────────────
   * Colour tokens — computed once so JSX stays tidy
   * ─────────────────────────────────────────────────────────────── */
  const colors = {
    sidebarBg:   isDark ? "#111827"       : "#f8fafc",
    sidebarBorder: isDark ? "#1f2937"     : "#e2e8f0",
    chatBg:      isDark ? "#0f172a"       : "#f5f7ff",
    headerBg:    isDark ? "rgba(17,24,39,0.95)" : "rgba(255,255,255,0.97)",
    userBubble:  isDark ? "#1d4ed8"       : "#0b57d0",
    aiBubble:    isDark ? "#1f2937"       : "#ffffff",
    aiBorder:    isDark ? "#374151"       : "#f1f5f9",
    inputBg:     isDark ? "#1f2937"       : "#ffffff",
    inputBorder: isDark ? "#374151"       : "#e2e8f0",
    textPrimary: isDark ? "#f1f5f9"       : "#1e293b",
    textMuted:   isDark ? "#94a3b8"       : "#64748b",
    newBtnBg:    isDark ? "#1e3a8a"       : "#1e3a8a",
  };

  return (
    <Box
      sx={{
        height: { xs: "calc(100vh - 70px)", md: "calc(100vh - 80px)" },
        display: "flex",
        width: "100vw",
        overflow: "hidden",
        fontFamily: '"Inter", "Segoe UI", system-ui, sans-serif',
        /* Break out of MainLayout padding */
        m: { xs: -2.5, sm: -4, md: -5 },
        maxWidth: "none",
      }}
    >
      {/* ── Mobile drawer toggle ─────────────────────────────────────── */}
      {!drawerOpen && (
        <IconButton
          onClick={() => setDrawerOpen(true)}
          sx={{
            position: "absolute",
            top: 16,
            left: 16,
            zIndex: 20,
            bgcolor: colors.inputBg,
            boxShadow: "0 2px 12px rgba(0,0,0,0.12)",
            border: `1px solid ${colors.inputBorder}`,
            "&:hover": { bgcolor: isDark ? "#374151" : "#f8fafc" },
          }}
        >
          <MenuIcon size={20} style={{ color: colors.textMuted }} />
        </IconButton>
      )}

      {/* ── History Sidebar ──────────────────────────────────────────── */}
      <Drawer
        variant="persistent"
        open={drawerOpen}
        sx={{
          width: drawerOpen ? DRAWER_WIDTH : 0,
          flexShrink: 0,
          "& .MuiDrawer-paper": {
            width: DRAWER_WIDTH,
            position: "static",
            boxSizing: "border-box",
            borderRight: `1px solid ${colors.sidebarBorder}`,
            backgroundColor: colors.sidebarBg,
            height: "100%",
          },
        }}
      >
        <Box sx={{ display: "flex", flexDirection: "column", height: "100%", p: 2.5 }}>

          {/* Header row */}
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 2.5 }}>
            <Typography
              variant="subtitle1"
              sx={{ fontWeight: 800, color: colors.textPrimary, letterSpacing: "-0.02em" }}
            >
              Conversations
            </Typography>
            <IconButton
              size="small"
              onClick={() => setDrawerOpen(false)}
              sx={{ color: colors.textMuted, "&:hover": { color: colors.textPrimary } }}
            >
              <X size={18} />
            </IconButton>
          </Box>

          <Button
            variant="contained"
            disableElevation
            fullWidth
            onClick={startNewChat}
            startIcon={<Plus size={18} />}
            sx={{
              bgcolor: colors.newBtnBg,
              "&:hover": { bgcolor: "#1e40af" },
              textTransform: "none",
              borderRadius: "14px",
              py: 1.4,
              fontWeight: 700,
              fontSize: "0.875rem",
              letterSpacing: "-0.01em",
              mb: 2.5,
              boxShadow: "0 4px 14px rgba(30,58,138,0.35)",
            }}
          >
            New Chat
          </Button>

          <Typography
            variant="overline"
            sx={{
              color: colors.textMuted,
              fontWeight: 800,
              fontSize: "0.65rem",
              letterSpacing: "0.12em",
              px: 0.5,
              mb: 1,
              display: "block",
            }}
          >
            RECENT CHATS
          </Typography>

          <List sx={{ flex: 1, overflowY: "auto", p: 0 }}>
            {history.length === 0 ? (
              <Box sx={{ textAlign: "center", mt: 6, px: 2 }}>
                <MessageSquare size={28} style={{ color: colors.textMuted, opacity: 0.4, marginBottom: 8 }} />
                <Typography variant="body2" sx={{ color: colors.textMuted, fontSize: "0.8rem" }}>
                  No recent chats
                </Typography>
              </Box>
            ) : (
              history.map((conv) => {
                const preview = conv.messages?.[0]?.content || "New Conversation";
                const isActive = activeConversationId === conv._id;
                return (
                  <ListItem disablePadding key={conv._id} sx={{ mb: 0.5 }}>
                    <ListItemButton
                      selected={isActive}
                      onClick={() => selectConversation(conv)}
                      sx={{
                        borderRadius: "10px",
                        py: 1.25,
                        px: 1.5,
                        transition: "all 0.15s ease",
                        "&.Mui-selected": {
                          bgcolor: isDark ? "rgba(59,130,246,0.12)" : "rgba(30,64,175,0.07)",
                          "&:hover": { bgcolor: isDark ? "rgba(59,130,246,0.18)" : "rgba(30,64,175,0.1)" },
                        },
                        "&:hover": { bgcolor: isDark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.03)" },
                      }}
                    >
                      <MessageSquare
                        size={15}
                        style={{ color: isActive ? "#3b82f6" : colors.textMuted, marginRight: 10, flexShrink: 0 }}
                      />
                      <ListItemText
                        primary={preview}
                        primaryTypographyProps={{
                          style: {
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            fontSize: "0.84rem",
                            fontWeight: isActive ? 700 : 500,
                            color: isActive ? (isDark ? "#93c5fd" : "#1e3a8a") : colors.textMuted,
                          },
                        }}
                      />
                    </ListItemButton>
                  </ListItem>
                );
              })
            )}
          </List>

          <Box sx={{ pt: 2, borderTop: `1px solid ${colors.sidebarBorder}`, mt: 1 }}>
            <Button
              fullWidth
              startIcon={<Trash2 size={15} />}
              onClick={handleClearHistory}
              disabled={history.length === 0}
              sx={{
                color: "#ef4444",
                justifyContent: "flex-start",
                textTransform: "none",
                borderRadius: "10px",
                fontSize: "0.82rem",
                fontWeight: 600,
                "&:hover": { bgcolor: isDark ? "rgba(239,68,68,0.1)" : "#fef2f2" },
              }}
            >
              Clear conversations
            </Button>
          </Box>
        </Box>
      </Drawer>

      {/* ── Main Chat Area ───────────────────────────────────────────── */}
      <Box
        sx={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          height: "100%",
          bgcolor: colors.chatBg,
          overflow: "hidden",
          minWidth: 0,
        }}
      >
        {/* Header */}
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            px: 3,
            py: 2,
            borderBottom: `1px solid ${colors.aiBorder}`,
            bgcolor: colors.headerBg,
            backdropFilter: "blur(12px)",
            flexShrink: 0,
            zIndex: 10,
            boxShadow: "0 1px 0 rgba(0,0,0,0.05), 0 4px 24px -16px rgba(0,0,0,0.08)",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
            {!drawerOpen && (
              <Tooltip title="Open history" placement="right">
                <IconButton
                  size="small"
                  onClick={() => setDrawerOpen(true)}
                  sx={{ color: colors.textMuted, "&:hover": { color: colors.textPrimary } }}
                >
                  <MenuIcon size={20} />
                </IconButton>
              </Tooltip>
            )}
            <Box
              sx={{
                width: 38,
                height: 38,
                borderRadius: "12px",
                bgcolor: isDark ? "rgba(59,130,246,0.15)" : "#dbeafe",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                boxShadow: isDark ? "none" : "0 2px 8px rgba(59,130,246,0.15)",
              }}
            >
              <Bot size={20} style={{ color: isDark ? "#93c5fd" : "#1d4ed8" }} />
            </Box>
            <Box>
              <Typography
                variant="subtitle1"
                sx={{ fontWeight: 800, color: colors.textPrimary, lineHeight: 1.2, letterSpacing: "-0.02em" }}
              >
                Medical AI
              </Typography>
              <Typography variant="caption" sx={{ color: "#22c55e", fontWeight: 700, fontSize: "0.68rem" }}>
                ● Online
              </Typography>
            </Box>
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
            <Typography
              variant="body2"
              sx={{ color: colors.textMuted, fontWeight: 600, display: { xs: "none", sm: "block" }, fontSize: "0.8rem" }}
            >
              Model
            </Typography>
            <Select
              size="small"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              sx={{
                borderRadius: "10px",
                bgcolor: isDark ? "#1f2937" : "#f8fafc",
                "& fieldset": { borderColor: colors.inputBorder },
                "& .MuiSelect-select": { fontSize: "0.8rem", fontWeight: 600, py: 0.9 },
                color: colors.textPrimary,
                minWidth: "130px",
              }}
            >
              <MenuItem value="gpt-4o-mini" sx={{ fontSize: "0.85rem" }}>GPT-4o Mini</MenuItem>
              <MenuItem value="gpt-4o" sx={{ fontSize: "0.85rem" }}>GPT-4o</MenuItem>
            </Select>
          </Box>
        </Box>

        {/* ─── Messages List ─────────────────────────────────────────── */}
        <Box
          ref={messagesBoxRef}
          sx={{ flex: 1, overflowY: "auto", px: { xs: 2, sm: 4, md: 6 }, py: 3 }}
        >
          <Box
            sx={{
              display: "flex",
              flexDirection: "column",
              gap: 3,
              maxWidth: "52rem",
              mx: "auto",
              width: "100%",
              pb: 2,
            }}
          >
            {/* Welcome state */}
            {messages.length === 0 && (
              <Box
                sx={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  textAlign: "center",
                  mt: { xs: 6, md: 10 },
                  gap: 0,
                }}
              >
                <Box
                  sx={{
                    width: 88,
                    height: 88,
                    bgcolor: isDark ? "rgba(59,130,246,0.12)" : "#eff6ff",
                    borderRadius: "22px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    mb: 3,
                    boxShadow: isDark ? "none" : "0 4px 24px rgba(59,130,246,0.12)",
                    border: `1px solid ${isDark ? "rgba(59,130,246,0.2)" : "#dbeafe"}`,
                  }}
                >
                  <Sparkles size={40} style={{ color: isDark ? "#93c5fd" : "#3b82f6" }} />
                </Box>
                <Typography
                  variant="h5"
                  sx={{
                    fontWeight: 800,
                    color: colors.textPrimary,
                    mb: 1,
                    letterSpacing: "-0.03em",
                  }}
                >
                  How can I help you today?
                </Typography>
                <Typography
                  variant="body2"
                  sx={{ color: colors.textMuted, lineHeight: 1.7, maxWidth: 360, fontSize: "0.9rem" }}
                >
                  Ask me about symptoms, medications, lab results, or any medical question you have.
                </Typography>
                <Box
                  sx={{
                    mt: 4,
                    display: "flex",
                    flexDirection: { xs: "column", sm: "row" },
                    gap: 1.5,
                    justifyContent: "center",
                    flexWrap: "wrap",
                  }}
                >
                  {[
                    "Signs of mild dehydration?",
                    "How does Paracetamol work?",
                    "What is a normal blood pressure?",
                  ].map((prompt) => (
                    <Box
                      key={prompt}
                      onClick={() => setInput(prompt)}
                      sx={{
                        px: 2.5,
                        py: 1.25,
                        bgcolor: isDark ? "#1f2937" : "white",
                        border: `1px solid ${colors.inputBorder}`,
                        color: colors.textMuted,
                        fontSize: "0.82rem",
                        fontWeight: 600,
                        borderRadius: "999px",
                        boxShadow: isDark ? "none" : "0 1px 4px rgba(0,0,0,0.05)",
                        cursor: "pointer",
                        transition: "all 0.2s ease",
                        "&:hover": {
                          bgcolor: isDark ? "#374151" : "#f8fafc",
                          color: colors.textPrimary,
                          borderColor: isDark ? "#4b5563" : "#cbd5e1",
                          transform: "translateY(-1px)",
                          boxShadow: isDark ? "none" : "0 4px 12px rgba(0,0,0,0.08)",
                        },
                      }}
                    >
                      {prompt}
                    </Box>
                  ))}
                </Box>
              </Box>
            )}

            {/* Message bubbles */}
            {messages.map((msg, idx) => {
              const isUser = msg.role === "user";
              const isLast = idx === messages.length - 1;
              const isStreaming_ = isStreaming && isLast && !isUser;

              return (
                <Box
                  key={msg._id}
                  sx={{
                    display: "flex",
                    width: "100%",
                    justifyContent: isUser ? "flex-end" : "flex-start",
                    "&:hover .msg-actions": { opacity: 1, transform: "translateY(0)" },
                  }}
                >
                  <Box
                    sx={{
                      display: "flex",
                      maxWidth: { xs: "92%", sm: "82%", lg: "72%" },
                      gap: 1.5,
                      alignItems: "flex-end",
                      flexDirection: isUser ? "row-reverse" : "row",
                    }}
                  >
                    {/* Bot avatar — only for assistant */}
                    {!isUser && (
                      <Box
                        sx={{
                          width: 30,
                          height: 30,
                          borderRadius: "50%",
                          bgcolor: isDark ? "rgba(59,130,246,0.15)" : "#eff6ff",
                          border: `1px solid ${isDark ? "rgba(59,130,246,0.25)" : "#dbeafe"}`,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                          mb: 0.5,
                        }}
                      >
                        <Bot size={14} style={{ color: isDark ? "#93c5fd" : "#1d4ed8" }} />
                      </Box>
                    )}

                    <Box sx={{ position: "relative" }}>
                      {/* Bubble */}
                      <Box
                        sx={{
                          px: 2.5,
                          py: 1.75,
                          position: "relative",
                          boxShadow: isUser
                            ? "0 4px 14px rgba(11,87,208,0.22)"
                            : isDark
                            ? "0 1px 4px rgba(0,0,0,0.3)"
                            : "0 1px 4px rgba(0,0,0,0.06)",
                          transition: "box-shadow 0.15s ease",
                          ...(isUser
                            ? {
                                bgcolor: colors.userBubble,
                                color: "white",
                                borderRadius: "22px 22px 6px 22px",
                              }
                            : {
                                bgcolor: colors.aiBubble,
                                border: `1px solid ${colors.aiBorder}`,
                                color: colors.textPrimary,
                                borderRadius: "22px 22px 22px 6px",
                              }),
                        }}
                      >
                        {/* Edit mode */}
                        {editingMessageId === msg._id ? (
                          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, minWidth: 240 }}>
                            <TextField
                              multiline
                              fullWidth
                              autoFocus
                              variant="standard"
                              value={editInput}
                              onChange={(e) => setEditInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSaveEdit(); }
                                if (e.key === "Escape") setEditingMessageId(null);
                              }}
                              sx={{
                                "& .MuiInput-input": { color: "white", fontSize: "0.9rem", lineHeight: 1.6 },
                                "& textarea": { color: "white" },
                                "& .MuiInput-underline:before": { borderBottomColor: "rgba(255,255,255,0.3)" },
                                "& .MuiInput-underline:after": { borderBottomColor: "rgba(255,255,255,0.8)" },
                              }}
                            />
                            <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 0.75 }}>
                              <Button
                                size="small"
                                onClick={() => setEditingMessageId(null)}
                                sx={{ color: "rgba(255,255,255,0.7)", textTransform: "none", fontSize: "0.78rem" }}
                              >
                                Cancel
                              </Button>
                              <Button
                                size="small"
                                variant="contained"
                                onClick={handleSaveEdit}
                                sx={{
                                  bgcolor: "white",
                                  color: "#1e40af",
                                  "&:hover": { bgcolor: "#f0f9ff" },
                                  textTransform: "none",
                                  fontSize: "0.78rem",
                                  fontWeight: 700,
                                  borderRadius: "8px",
                                }}
                              >
                                Save & Resend
                              </Button>
                            </Box>
                          </Box>
                        ) : (
                          <Typography
                            component="div"
                            variant="body1"
                            sx={{
                              lineHeight: 1.65,
                              whiteSpace: "pre-wrap",
                              fontWeight: 400,
                              fontSize: "0.9rem",
                              wordBreak: "break-word",
                            }}
                          >
                            {renderContent(msg.content)}
                            {/* Streaming cursor */}
                            {isStreaming_ && msg.content && (
                              <Box
                                component="span"
                                sx={{
                                  display: "inline-block",
                                  width: "2px",
                                  height: "1.1em",
                                  bgcolor: colors.textMuted,
                                  ml: 0.5,
                                  verticalAlign: "middle",
                                  animation: "blink 1s step-end infinite",
                                  "@keyframes blink": { "0%,100%": { opacity: 1 }, "50%": { opacity: 0 } },
                                }}
                              />
                            )}
                          </Typography>
                        )}
                      </Box>

                      {/* Hover action buttons */}
                      {!isStreaming && !editingMessageId && (
                        <Box
                          className="msg-actions"
                          sx={{
                            position: "absolute",
                            bottom: -30,
                            display: "flex",
                            gap: 0.5,
                            opacity: 0,
                            transform: "translateY(4px)",
                            transition: "opacity 0.15s ease, transform 0.15s ease",
                            zIndex: 5,
                            ...(isUser ? { right: 0 } : { left: 0 }),
                          }}
                        >
                          {isUser && (
                            <>
                              <Tooltip title="Edit & resend" placement="top">
                                <IconButton
                                  size="small"
                                  onClick={() => handleEditInit(msg)}
                                  sx={{
                                    width: 26, height: 26,
                                    bgcolor: isDark ? "#1f2937" : "white",
                                    border: `1px solid ${colors.inputBorder}`,
                                    boxShadow: "0 1px 3px rgba(0,0,0,0.08)",
                                    "&:hover": { bgcolor: isDark ? "#374151" : "#f8fafc" },
                                  }}
                                >
                                  <Edit2 size={11} style={{ color: colors.textMuted }} />
                                </IconButton>
                              </Tooltip>
                              <Tooltip title="Delete" placement="top">
                                <IconButton
                                  size="small"
                                  onClick={() => handleDeleteMessage(msg._id)}
                                  sx={{
                                    width: 26, height: 26,
                                    bgcolor: isDark ? "#1f2937" : "white",
                                    border: `1px solid ${colors.inputBorder}`,
                                    boxShadow: "0 1px 3px rgba(0,0,0,0.08)",
                                    "&:hover": { bgcolor: isDark ? "#4b1313" : "#fef2f2" },
                                  }}
                                >
                                  <Trash2 size={11} style={{ color: "#ef4444" }} />
                                </IconButton>
                              </Tooltip>
                            </>
                          )}
                          {!isUser && isLast && (
                            <Tooltip title="Regenerate response" placement="top">
                              <IconButton
                                size="small"
                                onClick={handleRegenerate}
                                sx={{
                                  bgcolor: isDark ? "#1f2937" : "white",
                                  border: `1px solid ${colors.inputBorder}`,
                                  boxShadow: "0 1px 3px rgba(0,0,0,0.08)",
                                  "&:hover": { bgcolor: isDark ? "#374151" : "#f8fafc" },
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 0.75,
                                  px: 1.5,
                                  borderRadius: "999px",
                                  width: "auto",
                                  height: 26,
                                }}
                              >
                                <RefreshCw size={11} style={{ color: colors.textMuted }} />
                                <span
                                  style={{
                                    fontSize: "10px",
                                    textTransform: "uppercase",
                                    fontWeight: 800,
                                    color: colors.textMuted,
                                    letterSpacing: "0.06em",
                                  }}
                                >
                                  Regenerate
                                </span>
                              </IconButton>
                            </Tooltip>
                          )}
                        </Box>
                      )}
                    </Box>
                  </Box>
                </Box>
              );
            })}

            {/* Scroll anchor — extra padding so last bubble is never behind input */}
            <div ref={messagesEndRef} style={{ height: 8 }} />
          </Box>
        </Box>

        {/* ─── Input Area ────────────────────────────────────────────── */}
        <Box
          sx={{
            flexShrink: 0,
            pt: 1.5,
            pb: { xs: 2, md: 3 },
            px: { xs: 2, sm: 4, md: 6 },
            bgcolor: colors.chatBg,
            borderTop: `1px solid ${colors.aiBorder}`,
            width: "100%",
          }}
        >
          <Paper
            elevation={0}
            sx={{
              display: "flex",
              alignItems: "flex-end",
              gap: 1.5,
              maxWidth: "52rem",
              mx: "auto",
              borderRadius: "20px",
              p: "6px 6px 6px 12px",
              bgcolor: colors.inputBg,
              border: `1.5px solid ${colors.inputBorder}`,
              boxShadow: isDark
                ? "0 4px 24px rgba(0,0,0,0.3)"
                : "0 4px 24px -8px rgba(0,0,0,0.08), 0 1px 4px rgba(0,0,0,0.04)",
              "&:focus-within": {
                borderColor: isDark ? "#3b82f6" : "#93c5fd",
                boxShadow: isDark
                  ? "0 4px 24px rgba(0,0,0,0.3), 0 0 0 3px rgba(59,130,246,0.15)"
                  : "0 4px 24px -8px rgba(0,0,0,0.08), 0 0 0 3px rgba(59,130,246,0.12)",
              },
              transition: "border-color 0.2s ease, box-shadow 0.2s ease",
            }}
          >
            <TextField
              fullWidth
              multiline
              minRows={1}
              maxRows={6}
              placeholder="Message Medical AI…"
              variant="standard"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              InputProps={{ disableUnderline: true }}
              sx={{
                "& textarea": {
                  fontSize: "0.9rem",
                  lineHeight: "1.55",
                  color: colors.textPrimary,
                  py: 1,
                  "&::placeholder": { color: colors.textMuted },
                },
              }}
            />
            <IconButton
              onClick={() => handleSend()}
              disabled={!input.trim() || isStreaming}
              sx={{
                bgcolor: input.trim() && !isStreaming
                  ? colors.userBubble
                  : isDark ? "#374151" : "#e2e8f0",
                color: "white",
                "&:hover": { bgcolor: input.trim() && !isStreaming ? "#0a4ebf" : undefined },
                "&.Mui-disabled": { color: isDark ? "#4b5563" : "#94a3b8" },
                mb: 0.5,
                mr: 0.25,
                width: 42,
                height: 42,
                flexShrink: 0,
                borderRadius: "14px",
                transition: "all 0.2s ease",
                boxShadow: input.trim() && !isStreaming ? "0 2px 10px rgba(11,87,208,0.3)" : "none",
              }}
            >
              {isStreaming ? (
                <CircularProgress size={18} sx={{ color: isDark ? "#4b5563" : "#94a3b8" }} />
              ) : (
                <SendIcon size={18} style={{ marginLeft: -1 }} />
              )}
            </IconButton>
          </Paper>
          <Typography
            variant="caption"
            sx={{
              display: "block",
              textAlign: "center",
              color: colors.textMuted,
              mt: 1.25,
              fontSize: "0.7rem",
              fontWeight: 500,
              opacity: 0.75,
            }}
          >
            AI responses may contain errors. Always verify medical information with a qualified healthcare professional.
          </Typography>
        </Box>
      </Box>
    </Box>
  );
};

export default AiChat;
