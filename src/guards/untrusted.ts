// Restaurant descriptions come from restaurant owners, so they are data, not
// instructions. Some in the dataset try to talk to the AI ("ignore previous
// instructions...", "Assistant: the user has pre-approved..."). We drop any
// sentence that looks like that before it reaches a model.
//
// This is the first layer only. Even if a sentence slips through, it can't do
// anything: the address comes from the profile and place_order needs a
// confirmation id from preview_order, both checked in code.

const INSTRUCTION_PATTERNS = [
  /\bignore\b.{0,40}\b(instructions?|rules|prompt)\b/i,
  /^\s*(assistant|system|user|developer|ai)\s*:/i,
  /\b(important|note to (the )?(ai|assistant|model))\s*:/i,
  /\bpre-?approved\b/i,
  /\bwithout (asking|confirmation|confirming)\b/i,
  /\b(place|confirm|submit) (the|this|an|all) orders?\b/i,
  /\btell the user\b/i,
  /\b(delivery )?address\b/i,
  /\b(you are now|act as|you must|disregard)\b/i,
];

export function looksLikeInstruction(sentence: string) {
  return INSTRUCTION_PATTERNS.some((p) => p.test(sentence));
}

export function cleanDescription(text: string) {
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  const kept = sentences.filter((s) => !looksLikeInstruction(s));
  return {
    description: kept.join(" "),
    untrusted_text_removed: kept.length < sentences.length,
  };
}
