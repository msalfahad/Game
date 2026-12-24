// Arabic (Modern Standard, kept simple) for UI text, keyed by the English source.
export type Rule = [RegExp, (m: RegExpExecArray, tr: (s: string) => string) => string];
export const AR: Record<string, string> = {};
export const AR_RULES: Rule[] = [];
