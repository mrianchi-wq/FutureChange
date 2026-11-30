import type { PoolClient } from "pg";

export type NotificationCategory = "application" | "automation" | "account" | "referral" | "system";

export async function createApplicantNotification(
  client: PoolClient,
  applicantUserId: string,
  category: NotificationCategory,
  title: string,
  message: string,
  payload: Record<string, unknown> = {}
): Promise<void> {
  const preference = await client.query(
    "SELECT in_app_enabled, application_updates, automation_updates, account_updates, referral_updates FROM applicant_notification_preferences WHERE applicant_user_id=$1",
    [applicantUserId]
  );
  const settings = preference.rows[0];
  if (settings?.in_app_enabled === false) return;
  const categoryPreference: Record<NotificationCategory, string> = {
    application: "application_updates",
    automation: "automation_updates",
    account: "account_updates",
    referral: "referral_updates",
    system: "in_app_enabled"
  };
  if (settings && settings[categoryPreference[category]] === false) return;
  await client.query(
    "INSERT INTO applicant_notifications(applicant_user_id,category,title,message,payload) VALUES($1,$2,$3,$4,$5::jsonb)",
    [applicantUserId,category,title.slice(0,180),message.slice(0,2000),JSON.stringify(payload)]
  );
}
