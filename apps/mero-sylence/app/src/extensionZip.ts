/**
 * The extension download the build links (`__EXTENSION_ZIP__`, extensionDownload.ts):
 * the zip beside the page, or on a Cloud node's page the GitHub release's asset for
 * its Calimero Cloud (`sylence-extension.zip`, or `sylence-extension-staging.zip`
 * on staging).
 */
export const EXTENSION_ZIP = typeof __EXTENSION_ZIP__ === "string" ? __EXTENSION_ZIP__ : "./sylence-extension.zip";

/** The file name the download is saved as: the link's last path segment. */
export function zipFileName(url: string): string {
  return url.split(/[?#]/)[0]!.split("/").pop() || "sylence-extension.zip";
}

/** What the person finds in their Downloads folder, for the steps and the walkthrough. */
export const EXTENSION_ZIP_NAME = zipFileName(EXTENSION_ZIP);
