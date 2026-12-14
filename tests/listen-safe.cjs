// Chromium refuses some ports (e.g. 6000) with ERR_UNSAFE_PORT; pick another random port when the OS hands one out.
const UNSAFE_PORTS=new Set([1719,1720,1723,2049,3659,4045,4190,5060,5061,6000,6566,6665,6666,6667,6668,6669,6679,6697,10080]);
module.exports.listenSafe=function listenSafe(server){
  return new Promise((resolve,reject)=>{
    const attempt=()=>server.listen(0,'127.0.0.1',()=>{
      if(UNSAFE_PORTS.has(server.address().port))server.close(attempt);else resolve();
    });
    server.once('error',reject);attempt();
  });
};
