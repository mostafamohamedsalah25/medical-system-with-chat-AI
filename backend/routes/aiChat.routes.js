import { Router } from "express";
import { protect } from "../middleware/auth.middleware.js";
import {
  generateResponse,
  getChatHistory,
  clearChatHistory,
  editMessage,
  deleteMessage,
} from "../controllers/aiChat.controller.js";

const router = Router();

router.use(protect); // All routes require authentication

router.post("/", generateResponse);
router.get("/history", getChatHistory);
router.delete("/history", clearChatHistory);
router.put("/message/:id", editMessage);
router.delete("/message/:id", deleteMessage);

export default router;
