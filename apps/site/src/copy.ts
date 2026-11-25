export const bindCopyButtons = (root: ParentNode = document) => {
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
    let reset: number | undefined;
    button.addEventListener("click", () => {
      const text = button.dataset["copy"];
      if (!text) return;
      void navigator.clipboard
        ?.writeText(text)
        .then(() => {
          button.textContent = "Copied";
          button.dataset["copied"] = "true";
          window.clearTimeout(reset);
          reset = window.setTimeout(() => {
            button.textContent = "Copy";
            delete button.dataset["copied"];
          }, 1800);
        })
        .catch(() => undefined);
    });
  }
};
