// Bun text imports: `import doc from "./x.md" with { type: "text" }`.
declare module "*.md" {
  const text: string;
  export default text;
}
