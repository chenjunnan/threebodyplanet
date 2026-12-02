import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const requireGame=createRequire(new URL('../../game/package.json',import.meta.url));
const {validateBytes}=requireGame('gltf-validator');
let bad=0;
for(const file of process.argv.slice(2)){
  const report=await validateBytes(await readFile(file),{uri:file,maxIssues:12});
  if(report.issues.numErrors){bad++;console.error(file,JSON.stringify(report.issues));}
}
if(bad) process.exitCode=1;
else console.log(`Khronos glTF Validator: ${process.argv.length-2} GLBs with zero errors`);
