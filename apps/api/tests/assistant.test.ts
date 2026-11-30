import assert from "node:assert/strict";
import test from "node:test";
import { explicitlyRequestedWriteTool } from "../src/assistant.js";

test("Smart AI may save a CV only after an explicit CV save request", () => {
  assert.equal(explicitlyRequestedWriteTool("save_resume_draft", "Please save my CV with these truthful details."), true);
  assert.equal(explicitlyRequestedWriteTool("save_resume_draft", "What does my resume currently contain?"), false);
});

test("Smart AI portfolio writes require an explicit portfolio instruction", () => {
  assert.equal(explicitlyRequestedWriteTool("add_portfolio_entry", "Add this project to my portfolio."), true);
  assert.equal(explicitlyRequestedWriteTool("add_portfolio_entry", "What is in my portfolio?"), false);
});

test("Smart AI job preferences are not confused with application authorization", () => {
  assert.equal(explicitlyRequestedWriteTool("save_job_preferences", "Save my job search preferences for remote HR jobs."), true);
  assert.equal(explicitlyRequestedWriteTool("save_job_preferences", "Find some remote HR jobs."), false);
});

test("Smart AI only records applications the applicant says they already submitted", () => {
  assert.equal(explicitlyRequestedWriteTool("record_manual_application", "I applied to this job. Please record my application."), true);
  assert.equal(explicitlyRequestedWriteTool("record_manual_application", "Please apply to this job for me."), false);
});
