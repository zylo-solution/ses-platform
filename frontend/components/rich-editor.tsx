"use client";

import * as React from "react";
import { Bold, Italic, Link2, List, ListOrdered, RemoveFormatting } from "lucide-react";

import { cn } from "@/lib/utils";

export interface EditorHandle {
  /** Inserts text (plain mode) or an HTML fragment (rich mode) at the caret. */
  insert: (text: string, html?: string) => void;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function plainToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

export function htmlToPlain(html: string): string {
  if (typeof document === "undefined") return html;
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li)>/gi, "\n\n")
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi, (_m, href: string, label: string) =>
      label.includes(href) ? label : `${label} ${href}`,
    );
  const el = document.createElement("div");
  el.innerHTML = withBreaks;
  return (el.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  isHtml: boolean;
  placeholder?: string;
}

export const BodyEditor = React.forwardRef<EditorHandle, Props>(function BodyEditor(
  { value, onChange, isHtml, placeholder },
  ref,
) {
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const richRef = React.useRef<HTMLDivElement>(null);
  const savedRange = React.useRef<Range | null>(null);

  // Keep the contentEditable DOM in sync without clobbering the caret while the user types.
  React.useEffect(() => {
    const el = richRef.current;
    if (isHtml && el && el.innerHTML !== value) el.innerHTML = value;
  }, [isHtml, value]);

  const emitRich = () => {
    const el = richRef.current;
    if (!el) return;
    const html = el.innerHTML === "<br>" ? "" : el.innerHTML;
    onChange(html);
  };

  const rememberSelection = () => {
    const sel = window.getSelection();
    const el = richRef.current;
    if (sel && sel.rangeCount > 0 && el && el.contains(sel.anchorNode)) savedRange.current = sel.getRangeAt(0).cloneRange();
  };

  const focusRich = () => {
    const el = richRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return;
    if (savedRange.current) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    } else {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  };

  const exec = (command: string, arg?: string) => {
    focusRich();
    document.execCommand(command, false, arg);
    rememberSelection();
    emitRich();
  };

  React.useImperativeHandle(ref, () => ({
    insert(text: string, html?: string) {
      if (isHtml) {
        focusRich();
        if (html) document.execCommand("insertHTML", false, html);
        else document.execCommand("insertText", false, text);
        rememberSelection();
        emitRich();
        return;
      }
      const ta = textareaRef.current;
      if (!ta) {
        onChange(value + text);
        return;
      }
      const start = ta.selectionStart ?? value.length;
      const end = ta.selectionEnd ?? value.length;
      onChange(value.slice(0, start) + text + value.slice(end));
      requestAnimationFrame(() => {
        ta.focus();
        ta.setSelectionRange(start + text.length, start + text.length);
      });
    },
  }));

  if (!isHtml) {
    return (
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        rows={14}
        className="w-full rounded-md border border-input bg-card px-3 py-2.5 font-mono text-sm leading-relaxed shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
    );
  }

  const tools: { icon: typeof Bold; label: string; run: () => void }[] = [
    { icon: Bold, label: "Bold", run: () => exec("bold") },
    { icon: Italic, label: "Italic", run: () => exec("italic") },
    {
      icon: Link2,
      label: "Link",
      run: () => {
        rememberSelection();
        const url = window.prompt("Link URL (https://…)", "https://");
        if (url && /^https?:\/\//i.test(url)) exec("createLink", url);
      },
    },
    { icon: List, label: "Bulleted list", run: () => exec("insertUnorderedList") },
    { icon: ListOrdered, label: "Numbered list", run: () => exec("insertOrderedList") },
    { icon: RemoveFormatting, label: "Clear formatting", run: () => exec("removeFormat") },
  ];

  return (
    <div className="overflow-hidden rounded-md border border-input bg-card shadow-sm focus-within:ring-2 focus-within:ring-ring">
      <div className="flex flex-wrap gap-0.5 border-b bg-muted/50 p-1">
        {tools.map((t) => (
          <button
            key={t.label}
            type="button"
            title={t.label}
            aria-label={t.label}
            onMouseDown={(e) => e.preventDefault()}
            onClick={t.run}
            className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <t.icon className="h-3.5 w-3.5" />
          </button>
        ))}
      </div>
      <div
        ref={richRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Email body"
        data-placeholder={placeholder}
        onInput={emitRich}
        onBlur={rememberSelection}
        onKeyUp={rememberSelection}
        onMouseUp={rememberSelection}
        className={cn("rich-editor min-h-[300px] px-3 py-2.5 text-sm leading-relaxed focus:outline-none [&_p]:mb-3")}
      />
    </div>
  );
});
