-- CreateIndex
CREATE INDEX "Conversation_orgId_userId_idx" ON "Conversation"("orgId", "userId");

-- CreateIndex
CREATE INDEX "Conversation_orgId_promptId_idx" ON "Conversation"("orgId", "promptId");
