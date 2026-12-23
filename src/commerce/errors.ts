// A refusal the caller should show to the user, with a code the agent (and
// tests) can check without parsing the message.
export class CommerceError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
