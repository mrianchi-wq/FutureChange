-- FutureChange Stage I.3: permit only verified referral-triggered cross-user notifications.
CREATE POLICY applicant_notifications_referral_insert ON applicant_notifications
  FOR INSERT TO futurechange_runtime
  WITH CHECK (
    category = 'referral'
    AND (
      EXISTS (
        SELECT 1 FROM referral_attributions a
        WHERE a.referred_user_id = app_current_user_id()
          AND a.referrer_user_id = applicant_notifications.applicant_user_id
      )
      OR EXISTS (
        SELECT 1 FROM referral_reward_ledger r
        WHERE r.referred_user_id = app_current_user_id()
          AND r.referrer_user_id = applicant_notifications.applicant_user_id
          AND (
            applicant_notifications.payload->>'rewardId' IS NULL
            OR r.id::text = applicant_notifications.payload->>'rewardId'
          )
      )
    )
  );
