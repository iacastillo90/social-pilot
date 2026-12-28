/** `corepack pnpm doctor`: revisa la configuración sin conectar con nada (ver scripts/doctor-lib.ts). */
import { diagnose, render } from "./doctor-lib.js";

const findings = diagnose(process.env);
console.log(render(findings));
process.exit(findings.some((f) => f.level === "error") ? 1 : 0);
