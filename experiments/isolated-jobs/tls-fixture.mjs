import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function credentials(dir,{fleet=false}={}) {
  const run=(...args)=>execFileSync("openssl",args,{cwd:dir,stdio:"pipe"});
  const read=name=>readFileSync(join(dir,name));
  const key=["-newkey","ec","-pkeyopt","ec_paramgen_curve:prime256v1","-nodes"];
  run("req","-new","-x509",...key,"-keyout","ca.key","-out","ca.pem","-days","1",
    "-subj","/CN=Local test CA","-addext","basicConstraints=critical,CA:TRUE");
  function leaf(name,usage) {
    run("req","-new",...key,"-keyout",name+".key","-out","leaf.csr","-subj","/CN="+usage);
    writeFileSync(join(dir,"ext"),"basicConstraints=critical,CA:FALSE\nextendedKeyUsage="+usage+"\nsubjectAltName=IP:127.0.0.1"+(fleet?",DNS:"+name:"")+"\n");
    run("x509","-req","-days","1","-in","leaf.csr","-CA","ca.pem","-CAkey","ca.key",
      "-CAcreateserial","-extfile","ext","-out",name+".pem");
    return {key:read(name+".key"),cert:read(name+".pem"),ca:read("ca.pem")};
  }
  return {...(fleet?{second:leaf("second","serverAuth"),issuer:leaf("issuer","clientAuth"),replacement:leaf("replacement","clientAuth")}:{}),server:leaf("host","serverAuth"),a:leaf("a","clientAuth"),b:leaf("b","clientAuth"),next:leaf("next","clientAuth")};
}
