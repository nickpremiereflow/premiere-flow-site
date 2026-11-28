import {readFile,writeFile} from 'node:fs/promises';
import {getDatabase} from '../server/database.mjs';
import {registerSource,importBusiness,importVerifications,enqueue,researchConfig,researchReport} from '../server/dealer-research.mjs';
import {ctSource,ctDealer,discoveryMatrix} from '../server/dealer-sources.mjs';
import {runResearchBatch} from '../server/dealer-workers.mjs';

const [command,configPath='research.config.json',inputPath]=process.argv.slice(2);
const file=JSON.parse(await readFile(configPath,'utf8')),config=researchConfig(file.limits);
if (command==='plan') {
  console.log(JSON.stringify({limits:config,matrix:discoveryMatrix(file.matrix),
    paidRunsStarted:0,registryCities:file.registryCities},null,2));
} else {
  if (!['configure','import','verify-import','queue','work','report'].includes(command)) throw new Error('Use plan, configure, import, verify-import, queue, work or report');
  const db=getDatabase('dealer-research');
  try {
    if (command==='configure') {
      for (const source of [ctSource,...(file.sources || [])]) await registerSource(db,source);
      console.log('Reviewed research sources configured.');
    }
    if (command==='import') {
      if (!inputPath) throw new Error('Provide a reviewed source export');
      const input=JSON.parse(await readFile(inputPath,'utf8'));
      let created=0,processed=0,skipped=0;
      for (const raw of input.rows) {
        const row=input.adapter==='ct' ? ctDealer(raw,input.retrievedAt) : raw;
        if (!row) {skipped++;continue;}
        const result=await importBusiness(db,input.sourceId || 'ct-dmv',row);
        processed++;if (result.created) created++;
      }
      console.log(JSON.stringify({processed,created,skipped}));
    }
    if (command==='verify-import') {
      if (!inputPath) throw new Error('Provide the existing verifier run export');
      console.log(JSON.stringify(await importVerifications(db,JSON.parse(await readFile(inputPath,'utf8')))));
    }
    if (command==='queue') {
      for (const city of file.registryCities || []) await enqueue(db,{lane:'coverage',
        key:'ct:'+city.toLowerCase()+':'+new Date().toISOString().slice(0,10),payload:{adapter:'ct',sourceId:ctSource.id,city}});
      for (const job of file.jobs || []) await enqueue(db,job);
      console.log('Research jobs queued.');
    }
    if (command==='work') console.log(JSON.stringify(await runResearchBatch(db,{config,maxJobs:file.maxJobs || 30}),null,2));
    if (command==='report') {
      const report=JSON.stringify(await researchReport(db,config),null,2);
      if (inputPath) {await writeFile(inputPath,report,{mode:0o600});console.log('Private research report saved.');}
      else console.log(report);
    }
  } finally {await db.end();}
}
