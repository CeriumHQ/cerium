import type { Kind } from "./release";

export type System = "mac" | "windows" | "linux";

/** What is on each sheet. `yours` stands in for `needs` where the browser says that this computer will do. */
export const systems: { id: System; name: string; needs: string; yours: string; file: Kind }[] = [
  {
    id: "mac",
    name: "Mac",
    needs: "Mac with Apple silicon (M1 or newer)",
    yours: "Ready for your Mac (Apple silicon)",
    file: "mac",
  },
  {
    id: "windows",
    name: "Windows",
    needs: "Windows 11 (Intel or AMD)",
    yours: "Ready for your Windows 11 PC",
    file: "windows",
  },
  {
    id: "linux",
    name: "Linux",
    needs: "Ubuntu, Mint, and Debian",
    yours: "Ubuntu, Mint, and Debian",
    file: "deb",
  },
];

export type Step = { title: string; more: string; command?: string };
const start = "Cerium detects the coding agents you already have and asks which project folder to open.";
const inDownloads = "Look in your Downloads folder.";

/** What to do with each file once it is there. */
export const steps: Record<Kind, Step[]> = {
  mac: [
    { title: "Open the downloaded file", more: `${inDownloads} A small window will appear.` },
    {
      title: "Drag Cerium into Applications",
      more: "Drop the Cerium icon onto the Applications folder right beside it.",
    },
    { title: "Launch Cerium from Applications", more: start },
  ],
  windows: [
    { title: "Run the installer", more: "Open the file in your Downloads folder." },
    {
      title: "Follow the prompts",
      more: "Click Next through the setup screens until it finishes. The default options are all you need.",
    },
    { title: "Open Cerium from the Start menu", more: start },
  ],
  deb: [
    { title: "Open the downloaded file", more: `${inDownloads} Your software installer will open.` },
    { title: "Click Install", more: "Enter your computer password when asked." },
    { title: "Open Cerium from your apps", more: start },
  ],
  rpm: [
    { title: "Open the downloaded file", more: `${inDownloads} Your software installer will open.` },
    { title: "Click Install", more: "Enter your computer password when asked." },
    { title: "Open Cerium from your apps", more: start },
  ],
  appimage: [
    { title: "Find the downloaded file", more: inDownloads },
    {
      title: "Make it executable",
      more: "Right click the file, open Properties, and turn on “Executable as Program”.",
    },
    { title: "Open the file", more: `No installation is needed. ${start}` },
  ],
};
/** For who gets stuck on a step. It is closed until it is asked for, and stands at that step. */
export const stuck: Partial<Record<Kind, { at: number; asks: string; title: string; text: string }>> = {
  mac: {
    at: 2,
    asks: "Won’t open?",
    title: "Opening Cerium the first time",
    text: "Open System Settings, then Privacy & Security. Scroll down and click Open Anyway next to Cerium. You only need to do this once.",
  },
  windows: {
    at: 0,
    asks: "Won’t open?",
    title: "Opening the installer",
    text: "If a blue window appears, click More info, then Run anyway.",
  },
};
export const updates: Record<Kind, string> = {
  mac: "Cerium checks for updates automatically.",
  windows: "Cerium checks for updates automatically.",
  appimage: "Cerium checks for updates automatically.",
  deb: "Return to this page whenever you want a newer version.",
  rpm: "Return to this page whenever you want a newer version.",
};

// In a terminal. The scripts are files of the release too.
const scripts = "https://github.com/CeriumHQ/cerium/releases/latest/download";
export const unix = `curl -fsSL ${scripts}/install.sh | sh`;
export const powershell = `irm ${scripts}/install.ps1 | iex`;
