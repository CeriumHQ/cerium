import { releases, repo } from "../shell/links";

export type File = { name: string; href: string; size: string };
export type Kind = "mac" | "windows" | "deb" | "rpm" | "appimage";
export type Release = { files: Record<Kind, File>; hosts: File[] };

const names: Record<Kind, RegExp> = {
  mac: /^Cerium-[\d.]+-arm64\.dmg$/,
  windows: /^Cerium-Setup-[\d.]+-x64\.exe$/,
  deb: /^cerium_[\d.]+_amd64\.deb$/,
  rpm: /^cerium-[\d.]+\.x86_64\.rpm$/,
  appimage: /^Cerium-[\d.]+-x86_64\.AppImage$/,
};

/** Where the relay leads to the newest stable installer (apps/relay/scripts/layout.ts). It knows better than this page, which is built before a release is out. */
const always: Record<Kind, string> = {
  mac: "/download/mac",
  windows: "/download",
  deb: "/download/deb",
  rpm: "/download/rpm",
  appimage: "/download/linux",
};
const called: Record<Kind, string> = {
  mac: "Cerium for Mac",
  windows: "Cerium for Windows",
  deb: "Cerium for Ubuntu, Mint, and Debian",
  rpm: "Cerium for Fedora and Red Hat",
  appimage: "Cerium for Linux",
};

/** The newest release, asked for while the site is built. Without an answer, the files have no size, and the ones for a terminal are found on GitHub. */
async function ask(): Promise<Release> {
  // Many builds share an address on GitHub's runners, and its limit for who asks without a name.
  const token = process.env["GH_TOKEN"];
  let all: File[] = [];
  try {
    const answer = await fetch(`${repo.replace("github.com", "api.github.com/repos")}/releases/latest`, {
      signal: AbortSignal.timeout(6000),
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!answer.ok) throw new Error(String(answer.status));
    const found: { assets: { name: string; size: number; browser_download_url: string }[] } =
      await answer.json();
    all = found.assets.map(({ name, size, browser_download_url: href }) => ({
      name,
      href,
      size: `${Math.round(size / 1e6)} MB`,
    }));
  } catch {
    console.warn(
      "GitHub did not say what is in the newest release, so the downloads page leaves out sizes and the files for a terminal.",
    );
  }
  const file = (kind: Kind): File => {
    const found = all.find((one) => names[kind].test(one.name));
    // Only the relay has these addresses.
    const href = import.meta.env.PROD ? always[kind] : (found?.href ?? releases);
    return { name: called[kind], href, size: found?.size ?? "" };
  };
  return {
    files: {
      mac: file("mac"),
      windows: file("windows"),
      deb: file("deb"),
      rpm: file("rpm"),
      appimage: file("appimage"),
    },
    hosts: all.filter(({ name }) => /^cerium-host-.*\.(tar\.gz|zip)$/.test(name)),
  };
}
let asked: Promise<Release> | undefined;
export const newest = () => (asked ??= ask());
