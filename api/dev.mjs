// Local runner: node --watch dev.mjs <tokenId>
import { writeFileSync } from "fs";
import { handler } from "./src/image.js";

const id = process.argv[2] ?? "1";
const res = await handler({ queryStringParameters: { id } });
const out = `/tmp/token-${id}.png`;
writeFileSync(out, Buffer.from(res.body, "base64"));
console.log("wrote", out);
