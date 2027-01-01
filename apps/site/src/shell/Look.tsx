import { Menu } from "as-one";
import { setMode, useMode } from "./theme";

const modes = ["System", "Light", "Dark"] as const;

/** At the foot of every page: light, dark, or as the system. */
export function Look() {
  const mode = useMode();
  return (
    <Menu.Root label="Theme">
      <Menu.Choice
        label="Color theme"
        options={modes}
        value={modes.find((one) => one.toLowerCase() === mode)!}
        onValueChange={(value) => setMode(value.toLowerCase() as typeof mode)}
      />
    </Menu.Root>
  );
}
