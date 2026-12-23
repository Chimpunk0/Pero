import ReactDOM from "react-dom/client";
import App from "./App";
import { glassAtStart, paintGlass } from "./lib/platform";
import "katex/dist/katex.min.css";

paintGlass(glassAtStart() === true);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <App />,
);
