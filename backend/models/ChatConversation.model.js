import mongoose from "mongoose";

const chatConversationSchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    openai_conv_id: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);

export default mongoose.model("ChatConversation", chatConversationSchema);
