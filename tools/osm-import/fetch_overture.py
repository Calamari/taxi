import sys, io, json, requests, pyarrow.parquet as pq, pyarrow as pa, concurrent.futures as cf, re
BASE="https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com"
REL="release/2026-12-16.0/"
BBOX=(9.975,53.543,10.033,53.595)  # xmin,ymin,xmax,ymax
S=requests.Session()
class RF(io.RawIOBase):
    def __init__(s,url,size): s.url=url; s.size=size; s.pos=0; s.cache={}
    def seekable(s): return True
    def readable(s): return True
    def tell(s): return s.pos
    def seek(s,o,w=0):
        s.pos = o if w==0 else s.pos+o if w==1 else s.size+o; return s.pos
    def readinto(s,b):
        n=min(len(b), s.size-s.pos)
        if n<=0: return 0
        r=S.get(s.url,headers={"Range":f"bytes={s.pos}-{s.pos+n-1}"}); d=r.content
        b[:len(d)]=d; s.pos+=len(d); return len(d)
def keys(prefix):
    out=[]; tok=None
    while True:
        u=f"{BASE}/?list-type=2&prefix={REL}{prefix}"+(f"&continuation-token={requests.utils.quote(tok)}" if tok else "")
        t=S.get(u).text
        out+=re.findall(r"<Key>([^<]*)</Key>.*?<Size>(\d+)</Size>",t)
        m=re.search(r"<NextContinuationToken>([^<]*)<",t)
        if not m: return out
        tok=m.group(1)
def hits(rg_md, sch):
    # find bbox stats
    names=[sch.column(i).path for i in range(len(sch))]
    st={}
    for i,n in enumerate(names):
        if n.startswith("bbox."):
            c=rg_md.column(i).statistics
            if c is None or not c.has_min_max: return True
            st[n]=(c.min,c.max)
    if not st: return True
    return not (st["bbox.xmin"][0]>BBOX[2] or st["bbox.xmax"][1]<BBOX[0] or st["bbox.ymin"][0]>BBOX[3] or st["bbox.ymax"][1]<BBOX[1])
def scan(key,size,cols):
    f=io.BufferedReader(RF(f"{BASE}/{key}",int(size)),buffer_size=1<<20)
    p=pq.ParquetFile(f); md=p.metadata
    rgs=[i for i in range(md.num_row_groups) if hits(md.row_group(i),md.schema)]
    tabs=[]
    for i in rgs:
        t=p.read_row_group(i,columns=cols)
        bb=t.column("bbox").combine_chunks()
        import pyarrow.compute as pc
        m=pc.and_(pc.and_(pc.less_equal(bb.field("xmin"),BBOX[2]),pc.greater_equal(bb.field("xmax"),BBOX[0])),
                  pc.and_(pc.less_equal(bb.field("ymin"),BBOX[3]),pc.greater_equal(bb.field("ymax"),BBOX[1])))
        t=t.filter(m)
        if t.num_rows: tabs.append(t)
    return key,len(rgs),tabs
theme,cols,out=sys.argv[1],sys.argv[2].split(","),sys.argv[3]
ks=keys(theme); print(len(ks),"files",file=sys.stderr)
alltabs=[]
with cf.ThreadPoolExecutor(16) as ex:
    for key,n,tabs in ex.map(lambda k: scan(k[0],k[1],cols), ks):
        if tabs: print(key.split('/')[-1][:20],n,sum(t.num_rows for t in tabs),file=sys.stderr)
        alltabs+=tabs
t=pa.concat_tables(alltabs) if alltabs else None
pq.write_table(t,out); print("rows",t.num_rows,file=sys.stderr)
