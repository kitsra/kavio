// Maximum-weight one-to-one matching of anonymous speaker clusters to
// annotated speakers. Rows and columns may be unmatched (zero padding).
// Hungarian algorithm with costs equal to negative shared speech seconds.
export function assignSpeakers(overlap) {
  const rows=[...overlap.keys()].sort();
  const columns=[...new Set([...overlap.values()].flatMap(row=>[...row.keys()]))].sort();
  const n=Math.max(rows.length,columns.length);
  if (n>128) throw new Error("Too many speakers for anonymous evaluation.");
  const zeroes=()=>new Float64Array(n+1);
  const u=zeroes(),v=zeroes(),owner=new Int32Array(n+1),via=new Int32Array(n+1);
  const weight=(i,j)=>overlap.get(rows[i-1])?.get(columns[j-1]) ?? 0;
  for (let i=1;i<=n;i++) {
    // Column zero is the root of the alternating path for this new row.
    owner[0]=i;
    let j=0;
    const visited=new Uint8Array(n+1),slack=zeroes().fill(Infinity);
    do {
      visited[j]=1;
      const row=owner[j];
      let delta=Infinity,next=0;
      for (let k=1;k<=n;k++) {
        if (visited[k]) continue;
        const cost=-weight(row,k)-u[row]-v[k];
        if (cost<slack[k]) {
          slack[k]=cost;
          via[k]=j;
        }
        if (slack[k]<delta) {
          delta=slack[k];
          next=k;
        }
      }
      for (let k=0;k<=n;k++) {
        if (visited[k]) {
          u[owner[k]]+=delta;
          v[k]-=delta;
        } else slack[k]-=delta;
      }
      j=next;
    } while (owner[j]);
    do {
      owner[j]=owner[via[j]];
      j=via[j];
    } while (j);
  }
  const assignment=new Map();
  for (let j=1;j<=n;j++) {
    if (weight(owner[j],j)>0) assignment.set(columns[j-1],rows[owner[j]-1]);
  }
  return assignment;
}
