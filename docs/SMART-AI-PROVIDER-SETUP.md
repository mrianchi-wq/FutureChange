# Smart AI provider configuration

FutureChange Smart AI runs from the **API server**, not the applicant's browser. Provider credentials must stay in server-side environment variables or a managed secret store.

## Google AI Studio / Gemini API

The API adapter supports Google's OpenAI-compatible Gemini endpoint:

`https://generativelanguage.googleapis.com/v1beta/openai`

Set these server environment variables:

- `GEMINI_API_KEY`: API key created in Google AI Studio. Keep it private.
- `GEMINI_MODEL`: a currently supported Gemini model ID for the project.

When `GEMINI_API_KEY` is set and `AI_API_BASE_URL` is not, FutureChange automatically uses the Gemini OpenAI-compatible endpoint. The adapter sends the key as an Authorization Bearer token and calls `/chat/completions`. Google documents this OpenAI-compatible endpoint and function-calling support. See:
- https://ai.google.dev/gemini-api/docs/openai
- https://developers.googleblog.com/gemini-is-now-accessible-from-the-openai-library/

The model ID is deliberately not hard-coded because model availability and names can change. Select a model available to the API key's Google AI Studio project.

## Other OpenAI-compatible providers

Set all three values:

- `AI_API_BASE_URL`: HTTPS base URL, without the `/chat/completions` suffix.
- `AI_API_KEY`: server-side provider key.
- `AI_MODEL`: provider model ID.

If both Gemini and generic variables are present, the explicit `AI_API_BASE_URL`, `AI_API_KEY` and `AI_MODEL` values take precedence.

## Google AI Studio Build Mode and GitHub

Google AI Studio Build Mode supports connecting an app to a GitHub repository and pulling updates through its GitHub settings. It also keeps its Gemini API key in a server-side secret rather than exposing it to the browser. See:
- https://ai.google.dev/gemini-api/docs/aistudio-build-mode

FutureChange is a monorepo with a React web client, a separate Node API, PostgreSQL migrations and Android packaging. Before syncing the existing AI Studio project, back it up and compare the repository structure. Do not overwrite the existing AI Studio app blindly. The GitHub feature branch is `feature/stage-a-cv-resume-engine`; `main` remains preserved.

If the FutureChange API is deployed outside AI Studio, copy the Gemini key into the API host's secret environment as `GEMINI_API_KEY`. Do not put it in `VITE_*` variables, browser code, Android assets, Git history or chat messages.

## Current state

- The Gemini-compatible provider adapter is implemented.
- No real Gemini key or model is configured in the repository.
- Smart AI returns a clear provider-not-configured response until the API host receives valid server-side credentials.
- Provider usage and costs follow the Google AI Studio project's limits and billing configuration.
