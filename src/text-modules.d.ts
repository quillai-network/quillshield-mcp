/** Markdown files imported as text (`with { type: "text" }`); bun build inlines them. */
declare module "*.md" {
  const text: string;
  export default text;
}
