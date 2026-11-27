import { z } from "zod";

export class InvalidWatchConfigError extends Error {}

/** The built-in group of reviewed pull requests that are worth another look. */
export const RESURFACE_GROUP_NAME = "Worth another look";

const pattern = z.string().refine(isRegularExpression, { error: (issue) => `invalid regular expression "${String(issue.input)}"` });

const filterSchema = z.strictObject({
  requested: z.enum(["me", "me-or-team", "nobody", "any"]).optional(),
  base: pattern.optional(),
  head: pattern.optional(),
  title: pattern.optional(),
  labels: z.array(z.string()).optional(),
  authors: z.array(z.string()).optional(),
  authorAssociation: z.array(z.string()).optional(),
  bots: z.boolean().optional(),
  draft: z.boolean().optional(),
});

const groupFields = {
  notify: z.enum(["dialog", "none"]).default("dialog"),
  remindEveryMinutes: z.number().positive().optional(),
  doneWhen: z.enum(["reviewed", "approved"]).default("reviewed"),
  autoReview: z.boolean().default(false),
  debounceMinutes: z.number().nonnegative().default(10),
  openBrowser: z.boolean().default(false),
  mode: z.enum(["full", "early"]).optional(),
  /** When set, automatic reviews run only for these author associations. */
  autoReviewAuthors: z.array(z.string()).optional(),
};

const groupSettingsSchema = z.strictObject(groupFields);

const ruleSchema = z.strictObject({
  name: z.string().min(1),
  match: filterSchema,
  except: filterSchema.optional(),
  ...groupFields,
});

const repositorySchema = z.strictObject({
  workingDirectory: z.string().min(1).optional(),
  ignore: z.array(filterSchema).default([]),
  rules: z.array(ruleSchema).superRefine(uniqueGroupNames).default([]),
  resurface: groupSettingsSchema.prefault({}),
});

export const watchConfigSchema = z.strictObject({
  pollMinutes: z.number().positive().default(5),
  maxConcurrentReviews: z.number().int().positive().default(1),
  readyExpiresHours: z.number().positive().default(24),
  repositories: z
    .record(z.string(), repositorySchema)
    .refine((repositories) => Object.keys(repositories).every(isRepositoryName), {
      error: (issue) => {
        const bad = Object.keys(issue.input as object).find((key) => !isRepositoryName(key));
        return `repository "${bad}" must be written as owner/repo`;
      },
    }),
});

export type Requested = "me" | "me-or-team" | "nobody" | "any";
export type Filter = z.infer<typeof filterSchema>;
export type GroupSettings = z.infer<typeof groupSettingsSchema>;
export type Rule = z.infer<typeof ruleSchema>;
export type RepositoryWatch = z.infer<typeof repositorySchema>;
export type WatchConfig = z.infer<typeof watchConfigSchema>;

/** Repositories are keyed as owner/repo. */
export function isRepositoryName(name: string): boolean {
  return /^[^/\s]+\/[^/\s]+$/.test(name);
}

/** A group's settings with every default applied. */
export function defaultGroupSettings(): GroupSettings {
  return groupSettingsSchema.parse({});
}

/** The groups used for a repository that has no configuration of its own. */
export function defaultRepositoryWatch(): RepositoryWatch {
  const group = defaultGroupSettings();
  return {
    ignore: [],
    rules: [{ name: "Awaiting your review", match: { requested: "me-or-team" }, ...group, remindEveryMinutes: 60 }],
    resurface: { ...group, remindEveryMinutes: 60 },
  };
}

export function repositoryWatch(config: WatchConfig | undefined, repo: string): RepositoryWatch {
  return config?.repositories[repo] ?? defaultRepositoryWatch();
}

/** Parses a watch block and names the repository and rule of every problem. */
export function parseWatchConfig(input: unknown): WatchConfig {
  const result = watchConfigSchema.safeParse(input);
  if (result.success) return result.data;
  throw new InvalidWatchConfigError(result.error.issues.map((issue) => `${describeLocation(input, issue.path)}${issue.message}`).join("\n"));
}

/** Dialogs, reminders, and the watcher's state know a group by its name, so two groups must never share one. */
function uniqueGroupNames(rules: { name: string }[], context: z.RefinementCtx): void {
  rules.forEach((rule, index) => {
    const message = rule.name === RESURFACE_GROUP_NAME
      ? `"${RESURFACE_GROUP_NAME}" is the built-in group for reviewed pull requests`
      : rules.findIndex((other) => other.name === rule.name) < index ? `another rule is already named "${rule.name}"` : undefined;
    if (message) context.addIssue({ code: "custom", message, path: [index, "name"] });
  });
}

function isRegularExpression(value: string): boolean {
  try {
    new RegExp(value);
    return true;
  } catch {
    return false;
  }
}

function describeLocation(input: unknown, path: PropertyKey[]): string {
  const parts: string[] = [];
  let node: unknown = input;
  for (let index = 0; index < path.length; index += 1) {
    const segment = path[index]!;
    node = typeof node === "object" && node !== null ? (node as Record<PropertyKey, unknown>)[segment] : undefined;
    if (path[index - 1] === "repositories") parts.push(`repository ${String(segment)}`);
    else if (path[index - 1] === "rules" && typeof segment === "number") {
      const name = (node as { name?: unknown } | undefined)?.name;
      parts.push(typeof name === "string" ? `rule "${name}"` : `rule ${segment + 1}`);
    } else if (typeof segment === "string" && segment !== "repositories" && segment !== "rules") parts.push(segment);
    else if (typeof segment === "number") parts.push(`entry ${segment + 1}`);
  }
  return parts.length > 0 ? `${parts.join(", ")}: ` : "";
}
