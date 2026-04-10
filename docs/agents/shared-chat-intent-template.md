# Shared Chat Intent Template

All Google Chat agents should use the shared route template to interpret free-form prompts probabilistically.

## Required modules

- `lib/google-chat/agentRouteTemplate.ts`
- `lib/google-chat/intent.ts`
- `lib/google-chat/ambiguity.ts`

## How to apply in a new agent route

1. Keep explicit slash commands as hard overrides (`/help`, `/reset`, etc.).
2. For non-slash input, call `resolveSharedAgentIntent(...)`.
3. Route by resolved intent (`help`, `reset`, `smalltalk`, `message`, and any agent-specific intents).
4. Use `transformedMessage` as the effective user input for downstream agent logic.
5. If `ambiguityApplied` is true, continue the active flow with the interpreted message.

## Example

```ts
const resolved = await resolveSharedAgentIntent({
  agentName: "Example Agent",
  modeHint: "example_agent",
  message: messageText,
  allowedIntents: ["help", "reset", "smalltalk", "message"],
  defaultIntent: "message",
  context: {
    hasState: Boolean(existingSession?.state),
    hasLastQuestion: Boolean(existingSession?.lastQuestion),
    lastQuestion: existingSession?.lastQuestion || "",
    hasAttachmentText: false,
  },
  intentGuidance: [
    "Choose smalltalk for greetings/chit-chat with no task intent.",
    "Choose message for actual work requests.",
  ],
});
```

This pattern is now used by both Pitch and Onboarding agents.
