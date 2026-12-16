import React from "react";
import { navigate } from "./navigation";

type LinkHref = string | { pathname?: string; search?: string; hash?: string };

export type LinkProps = {
  href: LinkHref;
  replace?: boolean;
  children?: React.ReactNode;
  onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  onNavigate?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick">;

function resolveHref(href: LinkHref): string {
  if (typeof href === "string") return href;
  const pathname = href.pathname ?? "/";
  const rawSearch = href.search ?? "";
  const search = rawSearch && !rawSearch.startsWith("?") ? `?${rawSearch}` : rawSearch;
  return `${pathname}${search}${href.hash ?? ""}`;
}

function shouldLeaveToBrowser(event: React.MouseEvent<HTMLAnchorElement>): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
}

export function useLinkStatus(): { pending: boolean } {
  return { pending: false };
}

export default function Link({
  href,
  replace = false,
  children,
  onClick,
  onNavigate,
  ...anchorProps
}: LinkProps) {
  const url = resolveHref(href);
  const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    onNavigate?.(event);
    if (event.defaultPrevented || shouldLeaveToBrowser(event)) return;
    event.preventDefault();
    navigate(url, replace ? "replace" : "push");
  };
  return (
    <a {...anchorProps} href={url} onClick={handleClick}>
      {children}
    </a>
  );
}
