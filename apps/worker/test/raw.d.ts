declare module "*?raw" {
  const source: string;
  export default source;
}

// Vite's import.meta.glob, used by tests that read the source (the Worker's own types don't include Vite's).
interface ImportMeta {
  glob<T>(
    pattern: string,
    options: { query?: string; import?: string; eager: true },
  ): Record<string, T>;
}
