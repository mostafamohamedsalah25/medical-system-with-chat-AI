import axiosInstance from "./axiosInstance";
import { ENDPOINTS } from "./endpoints";

export const aiChatApi = {
  // Fetch history of conversations
  getHistory: async () => {
    const response = await axiosInstance.get(ENDPOINTS.AI_CHAT.HISTORY);
    return response.data;
  },

  // Clear entire history
  clearHistory: async () => {
    const response = await axiosInstance.delete(ENDPOINTS.AI_CHAT.HISTORY);
    return response.data;
  },

  // Edit a specific message (backend also truncates all subsequent messages)
  editMessage: async (id, content) => {
    const response = await axiosInstance.put(ENDPOINTS.AI_CHAT.MESSAGE(id), { content });
    return response.data;
  },

  // Delete a specific message
  deleteMessage: async (id) => {
    const response = await axiosInstance.delete(ENDPOINTS.AI_CHAT.MESSAGE(id));
    return response.data;
  },

  /**
   * Stream a chat completion via SSE (fetch + ReadableStream).
   * We cannot use EventSource because it doesn't support POST with a
   * custom Authorization header.
   *
   * Guards:
   *  - `doneFired`  — ensures onDone is called at most once, whether the
   *                   stream ends via `[DONE]` sentinel or reader exhaustion.
   *  - Buffer logic — accumulates incomplete chunks across network flushes
   *                   so that JSON payloads are never parsed mid-byte.
   */
  streamChat: async (payload, onChunk, onDone, onError) => {
    const token = localStorage.getItem("accessToken");
    const baseUrl = import.meta.env.VITE_API_URL || "http://localhost:5000/api";

    let doneFired = false;
    const fireDone = () => {
      if (!doneFired) {
        doneFired = true;
        onDone?.();
      }
    };

    try {
      const response = await fetch(`${baseUrl}${ENDPOINTS.AI_CHAT.GENERATE}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        // Try to parse a structured error body from the server
        let errMsg = `HTTP ${response.status}`;
        try {
          const errBody = await response.json();
          errMsg = errBody?.message || errBody?.error || errMsg;
        } catch {
          try { errMsg = await response.text() || errMsg; } catch {}
        }
        throw new Error(errMsg);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          // Flush any residual data left in the buffer
          if (buffer.trim()) {
            const trimmed = buffer.trim();
            if (trimmed.startsWith("data: ")) {
              const dataStr = trimmed.substring(6);
              if (dataStr !== "[DONE]") {
                try { onChunk(JSON.parse(dataStr)); } catch {}
              }
            }
          }
          fireDone();
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        // Split on SSE line boundaries (double-newline or single-newline)
        const lines = buffer.split("\n");
        buffer = lines.pop(); // last element may be an incomplete line

        for (const line of lines) {
          const trimmedLine = line.trim();
          if (!trimmedLine) continue;

          if (trimmedLine.startsWith("data: ")) {
            const dataStr = trimmedLine.substring(6);

            if (dataStr === "[DONE]") {
              fireDone();
              return; // Exit the whole function — stream is complete
            }

            try {
              const dataObj = JSON.parse(dataStr);
              onChunk(dataObj);
            } catch {
              // Silently skip malformed JSON — already buffered at backend level
            }
          }
        }
      }
    } catch (err) {
      onError?.(err);
    }
  },
};
