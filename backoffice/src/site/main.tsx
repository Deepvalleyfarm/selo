import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./site.css";
import Site from "./Site";
import Pay from "./Pay";

// Personal payment link from the approval email: selonachipa.com/?pay=SNP-…&t=…
const q = new URLSearchParams(location.search);

createRoot(document.getElementById("root")!).render(<StrictMode>{q.get("pay") && q.get("t") ? <Pay code={q.get("pay")!} token={q.get("t")!} /> : <Site />}</StrictMode>);
