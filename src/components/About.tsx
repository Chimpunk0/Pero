import { useEffect, useState } from "react";
import icon from "../../src-tauri/icons/128x128@2x.png";
import { appVersion } from "../lib/platform";

/** The name, version, and purpose of the app. */
export function About() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    void appVersion()
      .then(setVersion)
      .catch(() => undefined);
  }, []);

  return (
    <div className="about">
      <img src={icon} alt="" width={96} height={96} />
      <h3>Pero</h3>
      {version && <p>Version {version}</p>}
      <p>A focused, lightweight Markdown editor by Simon Pollak.</p>
    </div>
  );
}
