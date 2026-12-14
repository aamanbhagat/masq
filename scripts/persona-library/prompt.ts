// Writes the app's own persona prompt (system text, answer schema, request with today's date) to prompt.json, so
// batch.py asks Claude exactly what "Make with AI" asks.
import fs from "node:fs";
import path from "node:path";
import { PERSONA_SCHEMA, PERSONA_SYSTEM, personaRequest } from "../../desktop/src/kit/persona";

const here = process.env.LIBRARY_HERE!;
const marker = "@@BRIEF@@";
fs.writeFileSync(path.join(here, "work", "prompt.json"), JSON.stringify({ system: PERSONA_SYSTEM, schema: PERSONA_SCHEMA, request: personaRequest(marker), marker }, null, 1));
console.log("prompt.json written");
