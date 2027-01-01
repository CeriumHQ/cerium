// Run in the head, before the first paint, so that nothing on the page moves when it is known whose computer this is.
// data-system: the sheet that is theirs. data-sure: and it will do. data-elsewhere: none of them will.
(() => {
  const { dataset } = document.documentElement;
  const said = navigator.userAgent;
  const touch = navigator.maxTouchPoints > 1;
  // An iPad says it is a Mac.
  if (/iPhone|iPad|iPod|Android|Mobile/.test(said) || (/Macintosh/.test(said) && touch))
    return void (dataset.elsewhere = "phone");
  const system = /Windows/.test(said)
    ? "windows"
    : /Macintosh/.test(said)
      ? "mac"
      : /Linux|X11|CrOS/.test(said)
        ? "linux"
        : "";
  if (!system) return;
  const not = (who) => {
    dataset.elsewhere = who;
    delete dataset.system;
  };
  if (/aarch64|armv\d/.test(said) && system === "linux") return not("linux");
  dataset.system = system;

  const more = navigator.userAgentData;
  if (more?.getHighEntropyValues) {
    more.getHighEntropyValues(["architecture", "platformVersion"]).then(
      ({ architecture, platformVersion }) => {
        const arm = architecture === "arm";
        if (!architecture) return;
        if (system === "mac") {
          if (arm) dataset.sure = "";
          else not("intel");
        }
        if (system === "linux" && arm) not("linux");
        // 13 and up is Windows 11.
        if (system === "windows") {
          if (arm || parseInt(platformVersion) < 13) not("windows");
          else dataset.sure = "";
        }
      },
      () => {},
    );
  } else if (system === "mac" && /Firefox/.test(said)) {
    // Firefox names the kind of graphics. Safari tells nobody, and there the sheet says what is needed.
    try {
      const gl = document.createElement("canvas").getContext("webgl");
      const graphics = String(gl?.getParameter(gl.RENDERER));
      if (/Intel|AMD|Radeon/.test(graphics)) not("intel");
      else if (/Apple/.test(graphics)) dataset.sure = "";
    } catch {}
  }
})();
