const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const dns=require('node:dns').promises,https=require('node:https');
const {download}=require('../services/applianceManualDownload');
const url='https://media3.bsh-group.com/Documents/manual.pdf';
const domains=['media3.bsh-group.com'];
test('downloader marks unavailable public transport/content for bounded recovery and preserves policy failures',async t=>{
 t.mock.method(dns,'lookup',async()=>[{address:'93.184.216.34',family:4}]);
 for(const scenario of ['missing','html','network','large','private']) {
  const request=new EventEmitter();request.destroy=error=>request.emit('error',error);
  const response=new EventEmitter();response.statusCode=scenario==='missing'?404:200;
  response.headers={'content-length':scenario==='large'?6*1024*1024:5};response.resume=()=>{};
  const get=t.mock.method(https,'get',(_url,_options,receive)=>{
   process.nextTick(()=>{if(scenario==='network')return request.emit('error',Error('Connection reset'));receive(response);response.emit('data',Buffer.from(scenario==='html'?'<html':'%PDF-'));response.emit('end');});return request;
  });
  if(scenario==='private')dns.lookup.mock.mockImplementation(async()=>[{address:'127.0.0.1',family:4}]);
  await assert.rejects(download(url,domains),error=>{
   assert.equal(error.code==='MANUAL_SOURCE_UNAVAILABLE',['missing','html','network'].includes(scenario),scenario);return true;
  });
  get.mock.restore();
 }
});
