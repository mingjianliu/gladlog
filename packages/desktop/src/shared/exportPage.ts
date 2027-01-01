/** What the off-screen export page tells main (`window.__gladlogExport`), and
 * main the page that asked: shared, so the two cannot drift. */
export type ExportPageState = "ready" | "no-data" | "error";

/** In the message of the error main rejects with when the export page could
 * not load the analysis tables (an IPC rejection carries its text only). */
export const EXPORT_NO_DATA = "export-no-data";
