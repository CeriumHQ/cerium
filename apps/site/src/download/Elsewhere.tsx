import { Button } from "as-one";
import { useState } from "react";
import { InBrowser } from "./InBrowser";

/** For who can't use one of the files here. mine.js says which of them is shown. */
export function Elsewhere() {
  const [sent, setSent] = useState<"Link copied" | "Sent">();
  const send = async () => {
    const url = location.origin + location.pathname;
    try {
      if (navigator.share) {
        await navigator.share({ title: "Download Cerium", url });
        setSent("Sent");
      } else {
        await navigator.clipboard.writeText(url);
        setSent("Link copied");
      }
    } catch {
      // Called off.
    }
  };
  return (
    <>
      <div className="elsewhere" data-for="phone">
        <div>
          <h2>Cerium runs on your computer</h2>
          <p>Send yourself this link and open it on your Mac, Windows, or Linux machine.</p>
        </div>
        <Button className="tall" status={sent ? "done" : "idle"} onClick={send}>
          {sent ?? "Send link to my computer"}
        </Button>
      </div>
      <div className="elsewhere" data-for="intel">
        <div>
          <h2>Your Mac has an Intel chip</h2>
          <p>
            The desktop app requires Apple silicon, but you can run the full Cerium app right in your browser.
          </p>
        </div>
        <InBrowser weight="solid" className="tall" />
      </div>
      <div className="elsewhere" data-for="windows">
        <div>
          <h2>Use Cerium in your browser</h2>
          <p>
            The desktop app requires Windows 11 on an Intel or AMD chip. On this computer, you can run the
            full app in your browser instead.
          </p>
        </div>
        <InBrowser windows weight="solid" className="tall" />
      </div>
      <div className="elsewhere" data-for="linux">
        <div>
          <h2>Use Cerium in your browser</h2>
          <p>
            The desktop app requires an Intel or AMD chip. On this computer, you can run the full app in your
            browser instead.
          </p>
        </div>
        <InBrowser linux weight="solid" className="tall" />
      </div>
    </>
  );
}
