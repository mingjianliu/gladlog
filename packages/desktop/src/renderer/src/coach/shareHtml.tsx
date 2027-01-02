import type { ComponentProps } from "react";

import { CoachShareDoc, SHARE_CSS } from "./CoachShareDoc";

/** One file that opens anywhere: no scripts, nothing loaded from elsewhere. */
export async function shareHtml(
  props: ComponentProps<typeof CoachShareDoc>,
): Promise<string> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const body = renderToStaticMarkup(<CoachShareDoc {...props} />);
  return `<!doctype html>
<html lang="${props.lang === "zh" ? "zh-CN" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${props.t("coach.region")}</title>
<style>body{margin:0;background:#17191e}${SHARE_CSS}</style>
</head>
<body>${body}</body>
</html>
`;
}
