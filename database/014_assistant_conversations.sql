-- FutureChange Stage G: durable user-owned Smart AI conversations.
CREATE TABLE assistant_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'New conversation' CHECK (length(title) BETWEEN 1 AND 180),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, applicant_user_id)
);
CREATE INDEX idx_assistant_conversations_owner ON assistant_conversations(applicant_user_id,updated_at DESC);
CREATE TABLE assistant_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL,
  applicant_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant','tool')),
  content text NOT NULL CHECK (length(content) <= 20000),
  tool_name text,
  tool_call_id text,
  tool_calls jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (conversation_id,applicant_user_id) REFERENCES assistant_conversations(id,applicant_user_id) ON DELETE CASCADE
);
CREATE INDEX idx_assistant_messages_conversation ON assistant_messages(applicant_user_id,conversation_id,created_at);
COMMENT ON TABLE assistant_conversations IS 'Private, user-owned Smart AI conversation history.';
COMMENT ON TABLE assistant_messages IS 'Private assistant chat messages and bounded tool execution history.';
