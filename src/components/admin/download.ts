/** Saves text as a file in the browser's download folder. */
export function downloadText(fileName: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

export const downloadFhir = (fileName: string, resource: unknown): void =>
  downloadText(fileName, JSON.stringify(resource, null, 2), "application/fhir+json");
