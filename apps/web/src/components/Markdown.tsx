import { type ReactNode } from "react";
import { type Block, type Inline, parseMarkdown } from "@/lib/markdown";
import { cn } from "@/lib/utils";

/**
 * The one way the app shows writing that people typed: task details, "what done looks like" and comments.
 * Everything becomes React elements from the reader in lib/markdown, so nothing anyone writes can become markup.
 * `renderText` lets a caller dress up plain text, for example to highlight @mentions in a comment.
 */
export function Markdown({
  source,
  className,
  renderText = (text) => text,
}: {
  source: string;
  className?: string;
  renderText?: (text: string) => ReactNode;
}) {
  return (
    <div className={cn("markdown flex flex-col gap-2 break-words", className)}>
      {parseMarkdown(source).map((block, index) => (
        <BlockView key={index} block={block} renderText={renderText} />
      ))}
    </div>
  );
}

type TextRenderer = (text: string) => ReactNode;

function BlockView({ block, renderText }: { block: Block; renderText: TextRenderer }) {
  switch (block.kind) {
    case "paragraph":
      return (
        <p>
          <Inlines nodes={block.children} renderText={renderText} />
        </p>
      );
    case "heading": {
      const Tag = (["h3", "h4", "h5"] as const)[block.level - 1] ?? "h5";
      return (
        <Tag className={cn("font-semibold", block.level === 1 ? "text-md" : "text-base")}>
          <Inlines nodes={block.children} renderText={renderText} />
        </Tag>
      );
    }
    case "code":
      return (
        <pre className="overflow-x-auto rounded-sm bg-muted px-3 py-2 font-mono text-sm whitespace-pre">
          <code>{block.text}</code>
        </pre>
      );
    case "list": {
      const items = block.items.map((item, index) => (
        <li key={index}>
          <Inlines nodes={item} renderText={renderText} />
        </li>
      ));
      return block.ordered ? (
        <ol start={block.start} className="flex list-decimal flex-col gap-1 pl-6">
          {items}
        </ol>
      ) : (
        <ul className="flex list-disc flex-col gap-1 pl-6">{items}</ul>
      );
    }
    case "quote":
      return (
        <blockquote className="flex flex-col gap-2 border-l-2 border-border pl-3 text-muted-foreground">
          {block.children.map((child, index) => (
            <BlockView key={index} block={child} renderText={renderText} />
          ))}
        </blockquote>
      );
    case "rule":
      return <hr className="border-border" />;
  }
}

function Inlines({ nodes, renderText }: { nodes: Inline[]; renderText: TextRenderer }) {
  return nodes.map((node, index) => {
    switch (node.kind) {
      case "text":
        return <span key={index}>{renderText(node.text)}</span>;
      case "break":
        return <br key={index} />;
      case "code":
        return (
          <code key={index} className="rounded-[3px] bg-muted px-1 font-mono text-[0.9em]">
            {node.text}
          </code>
        );
      case "strong":
        return (
          <strong key={index} className="font-semibold">
            <Inlines nodes={node.children} renderText={renderText} />
          </strong>
        );
      case "em":
        return (
          <em key={index}>
            <Inlines nodes={node.children} renderText={renderText} />
          </em>
        );
      case "link":
        return (
          <a
            key={index}
            href={node.href}
            className="text-link underline underline-offset-2"
            {...(node.external
              ? { target: "_blank", rel: "noopener noreferrer nofollow ugc" }
              : {})}
          >
            <Inlines nodes={node.children} renderText={renderText} />
          </a>
        );
    }
  });
}
