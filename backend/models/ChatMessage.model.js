import mongoose from "mongoose";

const chatMessageSchema = new mongoose.Schema(
  {
    conversation_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ChatConversation",
      required: true,
      index: true,
    },
    role: {
      type: String,
      enum: ["user", "assistant"],
      required: true,
    },
    content: {
      type: String,
      required: true,
    },
  },
  { timestamps: true }
);

// Compound index: optimises .find({ conversation_id }) sorted by createdAt
// AND the $gt truncation query used in editMessage (range scan on the same index).
chatMessageSchema.index({ conversation_id: 1, createdAt: 1 });

export default mongoose.model("ChatMessage", chatMessageSchema);

