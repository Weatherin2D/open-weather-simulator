// WebGL2 GPGPU backend for the QG weather model.
// Keeps state in float texture arrays and steps with fragment shaders.
(function (global) {
  "use strict";

  const VS = `#version 300 es
in vec2 a; out vec2 vUv;
void main(){ vUv=.5*(a+1.); gl_Position=vec4(a,0.,1.); }`;

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s) || "shader compile failed";
      gl.deleteShader(s);
      throw new Error(log + "\n----\n" + src.slice(0, 400));
    }
    return s;
  }
  function program(gl, fsSrc) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fsSrc));
    gl.bindAttribLocation(p, 0, "a");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(p) || "link failed");
    }
    return p;
  }

  function makeGL() {
    const canvas = document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 4;
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      depth: false,
      stencil: false,
      alpha: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
      failIfMajorPerformanceCaveat: false,
    });
    if (!gl) {
      console.warn("WebGL2 context unavailable");
      return null;
    }
    if (!gl.getExtension("EXT_color_buffer_float")) {
      console.warn("EXT_color_buffer_float missing");
      return null;
    }
    gl.getExtension("OES_texture_float_linear");
    // Probe R32F + RGBA32F renderability (needed for GPGPU targets).
    const fbo = gl.createFramebuffer();
    const probe = (internal, format, type) => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, 1, 1, 0, format, type, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.deleteTexture(tex);
      return ok;
    };
    const okRGBA = probe(gl.RGBA32F, gl.RGBA, gl.FLOAT);
    const okR = probe(gl.R32F, gl.RED, gl.FLOAT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    if (!okRGBA || !okR) {
      console.warn("Float render targets unavailable", { okRGBA, okR });
      return null;
    }
    return { gl, canvas };
  }

  function texArray(gl, w, h, depth, data) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R32F, w, h, depth, 0, gl.RED, gl.FLOAT, data || null);
    return t;
  }
  function tex2D(gl, w, h, data) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT, data || null);
    return t;
  }
  function tex2DRGBA(gl, w, h, data) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, data || null);
    return t;
  }

  function buildAll(gl) {
    const C = `#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler2DArray;
in vec2 vUv; out float o;
uniform ivec2 uSize; uniform float uD; uniform int uHemi;
uniform float uLatS,uLatN,uLon0,uDLon; uniform int uPeriodic;
int NX(){return uSize.x;} int NY(){return uSize.y;}
ivec2 pix(){return ivec2(gl_FragCoord.xy);}
int wrapX(int i){
  int n=NX();
  if(uPeriodic==1){ i%=n; if(i<0)i+=n; return i; }
  return clamp(i,0,n-1);
}
ivec2 nb(int i,int j){return ivec2(wrapX(i), clamp(j,0,NY()-1));}
float F(sampler2DArray t,int L,int i,int j){return texelFetch(t,ivec3(nb(i,j),L),0).r;}
float F2(sampler2D t,int i,int j){return texelFetch(t,nb(i,j),0).r;}
float latOf(int j){return uLatS+float(j)*(uLatN-uLatS)/max(1.,float(NY()-1));}
float absLat(int j){return abs(latOf(j));}
float lonOf(int i){return uLon0+float(i)*uDLon/float(NX());}
`;

    const P = {};
    P.copy = program(gl, C + `
uniform sampler2DArray uSrc; uniform int uLayer;
void main(){o=texelFetch(uSrc,ivec3(pix(),uLayer),0).r;}`);

    P.zToQm = program(gl, C + `
uniform sampler2DArray uZ; uniform float uVI[25]; uniform float uDD; uniform int uMode;
void main(){
  ivec2 p=pix();
  float z0=texelFetch(uZ,ivec3(p,0),0).r,z1=texelFetch(uZ,ivec3(p,1),0).r,z2=texelFetch(uZ,ivec3(p,2),0).r,z3=texelFetch(uZ,ivec3(p,3),0).r,z4=texelFetch(uZ,ivec3(p,4),0).r;
  int b=uMode*5; o=uDD*(uVI[b]*z0+uVI[b+1]*z1+uVI[b+2]*z2+uVI[b+3]*z3+uVI[b+4]*z4);
}`);

    // Red-black SOR for one Helmholtz mode. uPhase: 0=red, 1=black.
    P.sor = program(gl, C + `
uniform sampler2DArray uPm; uniform sampler2DArray uQm;
uniform int uMode; uniform int uPhase; uniform float uA; uniform float uB; uniform float uWN;
void main(){
  ivec2 p=pix(); int i=p.x,j=p.y;
  if(j==0){o=0.; return;}
  if(j==NY()-1){o=uWN; return;}
  if(((i+j)&1)!=uPhase){o=texelFetch(uPm,ivec3(p,uMode),0).r; return;}
  float n=F(uPm,uMode,i,j+1), s=F(uPm,uMode,i,j-1), e=F(uPm,uMode,i+1,j), w=F(uPm,uMode,i-1,j);
  float qm=texelFetch(uQm,ivec3(p,uMode),0).r;
  float cur=texelFetch(uPm,ivec3(p,uMode),0).r;
  o=uA*cur+uB*(e+w+n+s-qm);
}`);

    P.pmToP = program(gl, C + `
uniform sampler2DArray uPm; uniform float uVV[25]; uniform int uLev;
void main(){
  ivec2 p=pix();
  float a0=texelFetch(uPm,ivec3(p,0),0).r,a1=texelFetch(uPm,ivec3(p,1),0).r,a2=texelFetch(uPm,ivec3(p,2),0).r,a3=texelFetch(uPm,ivec3(p,3),0).r,a4=texelFetch(uPm,ivec3(p,4),0).r;
  int b=uLev*5; o=uVV[b]*a0+uVV[b+1]*a1+uVV[b+2]*a2+uVV[b+3]*a3+uVV[b+4]*a4;
}`);

    P.lapl = program(gl, C + `
uniform sampler2DArray uSrc; uniform int uLayer;
void main(){
  ivec2 p=pix(); int i=p.x,j=p.y;
  if(j==0||j==NY()-1){o=0.; return;}
  float c=texelFetch(uSrc,ivec3(p,uLayer),0).r;
  float e=F(uSrc,uLayer,i+1,j),w=F(uSrc,uLayer,i-1,j),n=F(uSrc,uLayer,i,j+1),s=F(uSrc,uLayer,i,j-1);
  o=(e+w+n+s-4.*c)/(uD*uD);
}`);

    // Arakawa Jacobian J(a,b) for layers uLa, uLb of two arrays (or same).
    P.jac = program(gl, C + `
uniform sampler2DArray uA; uniform sampler2DArray uB; uniform int uLa; uniform int uLb;
void main(){
  ivec2 p=pix(); int i=p.x,j=p.y;
  if(j==0||j==NY()-1){o=0.; return;}
  float k=1./(12.*uD*uD);
  float ae=F(uA,uLa,i+1,j),aw=F(uA,uLa,i-1,j),an=F(uA,uLa,i,j+1),as_=F(uA,uLa,i,j-1);
  float ane=F(uA,uLa,i+1,j+1),anw=F(uA,uLa,i-1,j+1),ase=F(uA,uLa,i+1,j-1),asw=F(uA,uLa,i-1,j-1);
  float be=F(uB,uLb,i+1,j),bw=F(uB,uLb,i-1,j),bn=F(uB,uLb,i,j+1),bs=F(uB,uLb,i,j-1);
  float bne=F(uB,uLb,i+1,j+1),bnw=F(uB,uLb,i-1,j+1),bse=F(uB,uLb,i+1,j-1),bsw=F(uB,uLb,i-1,j-1);
  float j1=(ae-aw)*(bn-bs)-(an-as_)*(be-bw);
  float j2=ae*(bne-bse)-aw*(bnw-bsw)-an*(bne-bnw)+as_*(bse-bsw);
  float j3=ane*(bn-be)-asw*(bw-bs)-anw*(bn-bw)+ase*(be-bs);
  o=(j1+j2+j3)*k;
}`);

    P.addTop = program(gl, C + `
uniform sampler2DArray uZ; uniform sampler2D uTop; uniform int uLayer; uniform int uIsTop;
void main(){
  ivec2 p=pix();
  float z=texelFetch(uZ,ivec3(p,uLayer),0).r;
  o=z+(uIsTop==1?texelFetch(uTop,p,0).r:0.);
}`);

    P.tend = program(gl, C + `
uniform sampler2DArray uZ,uP,uJQ,uLZ,uL4,uFF;
uniform sampler2D uLP,uLF,uQR;
uniform int uLayer; uniform int uIsTop;
uniform float uBeta,uRF,uRE,uNU,uNU4,uTAU,uLAT1,uTime,uStartDoy;
void main(){
  ivec2 p=pix(); int i=p.x,j=p.y;
  if(j==0||j==NY()-1){o=0.; return;}
  float z=texelFetch(uZ,ivec3(p,uLayer),0).r;
  float jq=texelFetch(uJQ,ivec3(p,uLayer),0).r;
  float lz=texelFetch(uLZ,ivec3(p,uLayer),0).r;
  float l4=texelFetch(uL4,ivec3(p,uLayer),0).r;
  float ff=texelFetch(uFF,ivec3(p,uLayer),0).r;
  float pe=F(uP,uLayer,i+1,j), pw=F(uP,uLayer,i-1,j);
  float m=0.;
  for(int ii=0;ii<2048;ii++){ if(ii>=NX()) break; m+=texelFetch(uZ,ivec3(ii,j,uLayer),0).r; }
  m/=float(NX());
  float rj=texelFetch(uQR,ivec2(j,uLayer),0).r;
  float ala=absLat(j);
  float edge=float(min(j,NY()-1-j));
  float sponge=3e-5*exp(-(edge*edge)/36.);
  if(uPeriodic==1){
    sponge+=3e-5*exp(-((ala-0.)/8.)*((ala-0.)/8.))+1.2e-5*exp(-((ala-uLAT1)/7.)*((ala-uLAT1)/7.));
  } else {
    float ex=float(min(i,NX()-1-i));
    sponge+=4e-5*exp(-(ex*ex)/25.);
  }
  float lf=texelFetch(uLF,p,0).r;
  float lp=texelFetch(uLP,p,0).r;
  float fric = uIsTop==1 ? uRE*(.7+.75*lf)*lp : 0.;
  float doy=uStartDoy+uTime/24.;
  float jetLat=45.+5.*cos(6.2831853*(doy-20.)/365.);
  float track=exp(-((ala-jetLat)/15.)*((ala-jetLat)/15.));
  float lon=lonOf(i);
  float sw=2.0e-11*track*(uLayer<3?1.:.55)*(sin((lon-float(uHemi)*35.)*0.01745329252)+.4*sin(2.*(lon+float(uHemi)*70.)*0.01745329252));
  o=-jq - uBeta*(pe-pw)/(2.*uD) - uRF*(z-m) - (m-rj)/uTAU + uNU*lz - uNU4*l4 + ff - sponge*(z-m) + sw - fric;
}`);

    P.rkBlend = program(gl, C + `
uniform sampler2DArray uZ0,uK1,uK2,uK3;
uniform int uLayer; uniform int uStage; uniform float uDt;
// stage 0: z = z0 + 0.5*dt*k1
// stage 1: z = z0 + dt*(2*k2 - k1)
// stage 2: z = z0 + dt/6*(k1+4*k2+k3)
void main(){
  ivec2 p=pix();
  float z0=texelFetch(uZ0,ivec3(p,uLayer),0).r;
  float k1=texelFetch(uK1,ivec3(p,uLayer),0).r;
  float k2=texelFetch(uK2,ivec3(p,uLayer),0).r;
  float k3=texelFetch(uK3,ivec3(p,uLayer),0).r;
  if(uStage==0) o=z0+.5*uDt*k1;
  else if(uStage==1) o=z0+uDt*(2.*k2-k1);
  else o=z0+uDt/6.*(k1+4.*k2+k3);
}`);

    P.cflCell = program(gl, C + `
uniform sampler2DArray uP;
void main(){
  ivec2 p=pix(); int i=p.x,j=p.y;
  if(j==0||j==NY()-1){o=0.; return;}
  float m=0.;
  for(int k=0;k<3;k++){
    float n=F(uP,k,i,j+1), s=F(uP,k,i,j-1), e=F(uP,k,i+1,j), w=F(uP,k,i-1,j);
    m=max(m, abs(n-s)+abs(e-w));
  }
  o=m/(2.*uD);
}`);

    P.damp = program(gl, C + `
uniform sampler2DArray uZ,uLZ; uniform int uLayer; uniform float uDamp;
void main(){
  ivec2 p=pix(); int j=p.y;
  float z=texelFetch(uZ,ivec3(p,uLayer),0).r;
  if(j==0||j==NY()-1){o=z; return;}
  float lz=texelFetch(uLZ,ivec3(p,uLayer),0).r;
  o=z+uDamp*uD*uD*lz;
}`);

    // Pack QR rows: texture width=NY, height=NLEV (or NY x 5). We'll use NY x 5 with (j,k).
    // Physics: large shader updating Ts,Wlo,Wmid,snow,soil and FF + diagnostic x fields.
    P.physics = program(gl, C + `
uniform sampler2DArray uZ,uP;
uniform sampler2D uQ,uLF,uSST0,uOGX,uOGY;
uniform float uCC[25];
uniform float uKTK[4];
uniform float uTime,uStartDoy,uDt;
uniform int uSol,uMoi,uLive,uOut; // uOut: 0 Ts,1 Wlo,2 Wmid,3 snow,4 soil, 10..14 FF layers, 20..29 x diag
uniform float uTR[5];
uniform float uPIK[5];
uniform float uZREF[5];
uniform float uF0ABS,uG;
uniform float uPL[5];
uniform float uMASSL[4];
uniform float uFLS[4];
uniform float uFCV[4];

float cl01(float x){return clamp(x,0.,1.);}
float es(float t){return 6.112*exp(17.67*t/(t+243.5));}
float rsat(float t,float q){float e=es(t); return .622*e/(q-e);}
float pws(float t){return 12.*exp(.067*t);}
float cloudTot(float rh,float a){return cl01(.05+.8*cl01((rh-.55)/.4)+.12*max(0.,a));}
float t2m(float t8,float ts){float a=t8+10.; return a+.35*(ts-a);}

void main(){
  ivec2 p=pix(); int i=p.x,j=p.y;
  int jn=min(j+1,NY()-1), js=max(j-1,0);
  float dy=float(jn-js)*uD;
  float lat=latOf(j);
  float ala=abs(lat);
  float pl=0.01745329252;
  float doy=uStartDoy+uTime/24.;
  float dec=-23.44*pl*cos(6.2831853*(doy+10.)/365.);
  float sd=sin(dec), cd=cos(dec);
  float ecc=1.+.033*cos(6.2831853*doy/365.);
  float ut=mod(uTime,24.);
  float seas=-float(uHemi)*cos(6.2831853*(doy-35.)/365.); // NH warm in Jul; SH warm in Jan
  float amp=3.0+1.6*cos((ala-40.)*pl);
  float sst0=texelFetch(uSST0,p,0).r;
  float sstNow=clamp(sst0+amp*seas*(.55+.45*cos(lonOf(i)*0.01745329252)), -1.8, 32.);

  // streamfunction / thickness temps
  float p0=texelFetch(uP,ivec3(p,0),0).r;
  float p1=texelFetch(uP,ivec3(p,1),0).r;
  float p2=texelFetch(uP,ivec3(p,2),0).r;
  float p3=texelFetch(uP,ivec3(p,3),0).r;
  float p4=texelFetch(uP,ivec3(p,4),0).r;
  float d0=uKTK[0]*(p0-p1), d1=uKTK[1]*(p1-p2), d2=uKTK[2]*(p2-p3), d3=uKTK[3]*(p3-p4);
  float tka0=uTR[0]+d0;
  float tka1=uTR[1]+(d0+d1)*.5;
  float tka2=uTR[2]+(d1+d2)*.5;
  float tka3=uTR[3]+(d2+d3)*.5;
  float tka4=uTR[4]+d3;
  float t8=tka4, t5=tka2;

  // winds at 850
  float u8=-(F(uP,4,i,jn)-F(uP,4,i,js))/dy;
  float v8=(F(uP,4,i+1,j)-F(uP,4,i-1,j))/(2.*uD);

  // moisture winds
  float uw=-(F(uP,3,i,jn)-F(uP,3,i,js)+F(uP,4,i,jn)-F(uP,4,i,js))/(2.*dy);
  float vw=(F(uP,3,i+1,j)-F(uP,3,i-1,j)+F(uP,4,i+1,j)-F(uP,4,i-1,j))/(4.*uD);
  float um=-(F(uP,2,i,jn)-F(uP,2,i,js)+F(uP,3,i,jn)-F(uP,3,i,js))/(2.*dy);
  float vm=(F(uP,2,i+1,j)-F(uP,2,i-1,j)+F(uP,3,i+1,j)-F(uP,3,i-1,j))/(4.*uD);

  // semi-Lagrangian sample helpers for Wlo/Wmid
  float Wlo0=texelFetch(uZ,ivec3(p,6),0).r;
  float Wmid0=texelFetch(uZ,ivec3(p,7),0).r;
  float Wlo=Wlo0, Wmid=Wmid0;
  if(uLive==1 && j>0 && j<NY()-1){
    float xi=float(i)-uw*uDt/uD; float yj=float(j)-vw*uDt/uD;
    yj=clamp(yj,1.,float(NY()-2));
    if(uPeriodic==1){ xi=mod(xi,float(NX())); if(xi<0.) xi+=float(NX()); }
    else { xi=clamp(xi,0.,float(NX())-1.001); }
    int i0=int(floor(xi)), j0=int(floor(yj));
    float fx=xi-float(i0), fy=yj-float(j0);
    int i1=wrapX(i0+1);
    float a00=texelFetch(uZ,ivec3(i0,j0,6),0).r, a10=texelFetch(uZ,ivec3(i1,j0,6),0).r;
    float a01=texelFetch(uZ,ivec3(i0,j0+1,6),0).r, a11=texelFetch(uZ,ivec3(i1,j0+1,6),0).r;
    Wlo=mix(mix(a00,a10,fx), mix(a01,a11,fx), fy);
    xi=float(i)-um*uDt/uD; yj=float(j)-vm*uDt/uD;
    yj=clamp(yj,1.,float(NY()-2));
    if(uPeriodic==1){ xi=mod(xi,float(NX())); if(xi<0.) xi+=float(NX()); }
    else { xi=clamp(xi,0.,float(NX())-1.001); }
    i0=int(floor(xi)); j0=int(floor(yj)); fx=xi-float(i0); fy=yj-float(j0); i1=wrapX(i0+1);
    a00=texelFetch(uZ,ivec3(i0,j0,7),0).r; a10=texelFetch(uZ,ivec3(i1,j0,7),0).r;
    a01=texelFetch(uZ,ivec3(i0,j0+1,7),0).r; a11=texelFetch(uZ,ivec3(i1,j0+1,7),0).r;
    Wmid=mix(mix(a00,a10,fx), mix(a01,a11,fx), fy);
  }

  float tx=uKTK[3]*((F(uP,3,i+1,j)-F(uP,4,i+1,j))-(F(uP,3,i-1,j)-F(uP,4,i-1,j)))/(2.*uD);
  float ty=uKTK[3]*((F(uP,3,i,jn)-F(uP,4,i,jn))-(F(uP,3,i,js)-F(uP,4,i,js)))/dy;
  float qjac=texelFetch(uQ,p,0).r;
  float ogx=texelFetch(uOGX,p,0).r, ogy=texelFetch(uOGY,p,0).r;
  float woro=u8*ogx+v8*ogy, oroUp=max(0.,woro), oroDn=max(0.,-woro);
  float aDyn=-qjac*1.2e9-4.5e4*(u8*tx+v8*ty);
  float aOro=28.*tanh(oroUp/0.012);
  float a=aDyn+aOro;
  float W0=Wlo+Wmid;
  float PWs=pws(t8), PWm=pws(t5);
  float rh=min(1.25, Wlo/max(PWs,1e-3));
  float rhm=min(1.25, Wmid/max(PWm,1e-3));
  float cld=cloudTot(.6*rh+.4*rhm,a);
  float lf=texelFetch(uLF,p,0).r;
  float tsC=texelFetch(uZ,ivec3(p,5),0).r;
  float snow=texelFetch(uZ,ivec3(p,8),0).r;
  float soil=texelFetch(uZ,ivec3(p,9),0).r;
  float ice=(1.-lf)*cl01((-1.2-sstNow)/1.2);
  float T2=t2m(t8,tsC);
  float thParc=(T2+273.15)*pow(1000./1013.25,.286);
  float TH0=(tka4+273.15)*uPIK[4];
  float TH1=(tka3+273.15)*uPIK[3];
  float TH2=(tka2+273.15)*uPIK[2];
  float TH3=(tka1+273.15)*uPIK[1];
  float TH4=(tka0+273.15)*uPIK[0];
  // CAPE/CIN: env θe from layer RH; parcel θe from potential temperature (matches CPU).
  float GR=9.81, CPA=1004., LV=2.5e6, HEFF=.6;
  float rhs=min(.95,.35+.55*rh);
  float rhL=clamp(rh,.05,1.05), rhM=clamp(rhm,.05,1.05);
  float rh0=rhL, rh1=.55*rhL+.45*rhM, rh2=min(rhM,.95), rh3=rh2, rh4=rh2;
  float te0=TH0*exp(LV*min(.98,rh0)*rsat(tka4,uPL[4])/(CPA*(tka4+273.15)));
  float te1=TH1*exp(LV*min(.98,rh1)*rsat(tka3,uPL[3])/(CPA*(tka3+273.15)));
  float te2=TH2*exp(LV*min(.98,rh2)*rsat(tka2,uPL[2])/(CPA*(tka2+273.15)));
  float te3=TH3*exp(LV*min(.98,rh3)*rsat(tka1,uPL[1])/(CPA*(tka1+273.15)));
  float te4=TH4*exp(LV*min(.98,rh4)*rsat(tka0,uPL[0])/(CPA*(tka0+273.15)));
  float tk=T2+273.15;
  float thParcCape=tk*pow(1000./1013.25,.286);
  float tep=thParcCape*exp(LV*min(.98,max(0.,rhs))*rsat(T2,1000.)/(CPA*tk));
  float z0=uZREF[4]+uF0ABS/uG*p4, z1=uZREF[3]+uF0ABS/uG*p3, z2=uZREF[2]+uF0ABS/uG*p2, z3=uZREF[1]+uF0ABS/uG*p1, z4=uZREF[0]+uF0ABS/uG*p0;
  float cape=0., cin=0.;
  float bA=GR*(tep-te0)/max(te0,1.), bB=GR*(tep-te1)/max(te1,1.), bm=.5*(bA+bB), dz=z1-z0;
  int stage=0; // 0=below LFC, 1=buoyant, 2=above EL
  if(bm>0.){cape+=bm*dz; stage=1;} else cin+=bm*dz;
  bA=bB; bB=GR*(tep-te2)/max(te2,1.); bm=.5*(bA+bB); dz=z2-z1;
  if(stage==0){if(bm>0.){cape+=bm*dz; stage=1;} else cin+=bm*dz;}
  else if(stage==1){if(bm>0.) cape+=bm*dz; else stage=2;}
  bA=bB; bB=GR*(tep-te3)/max(te3,1.); bm=.5*(bA+bB); dz=z3-z2;
  if(stage==0){if(bm>0.){cape+=bm*dz; stage=1;} else cin+=bm*dz;}
  else if(stage==1){if(bm>0.) cape+=bm*dz; else stage=2;}
  bA=bB; bB=GR*(tep-te4)/max(te4,1.); bm=.5*(bA+bB); dz=z4-z3;
  if(stage==0){if(bm>0.){cape+=bm*dz; stage=1;} else cin+=bm*dz;}
  else if(stage==1){if(bm>0.) cape+=bm*dz;}
  cape=min(max(0.,cape),6000.); cin=cape<50.?0.:max(cin,-400.);
  float b700=(thParc-TH1)/max(TH1,1.);
  float b500=(thParc-TH2)/max(TH2,1.);
  float instab=cl01(max(0.,b700)*10.+max(0.,b500)*14.+max(0.,T2-t8)/12.);
  float stab=cl01((2.-(T2-t8))/6.), unstab=cl01((T2-t8)/5.);
  float capeTrig=cl01((cape-50.)/700.)*cl01((180.+cin)/180.)*cl01((rh-.38)/.4);
  float hh=(ut+lonOf(i)/15.-12.)*3.14159265/12.;
  float sphi=sin(lat*pl), cphi=cos(lat*pl);
  float cz=sphi*sd+cphi*cd*cos(hh);
  float swin=uSol==1?1361.*ecc*max(0.,cz):0.;
  float sdn=swin*.78*(1.-.62*cld);
  float day=cl01(swin/350.);
  float albLand=.18+.12*cl01((.4-soil)/.4)+.45*cl01(snow/8.);
  float albOcean=.07+.5*ice;
  float alb=lf*albLand+(1.-lf)*albOcean;
  float swn=(1.-alb)*sdn;
  // stability-dependent 10 m wind reduction
  float red=.40+.30*(1.-stab)+.10*(1.-lf);
  float v10=red*length(vec2(u8,v8));
  float t2a=t8+10.;
  float hs=(8.+6.*unstab*day)*(.55+v10/9.);
  float tsky=t2a-18.+12.*cld+4.*cl01((W0-8.)/20.);
  float betaSoil=clamp(soil/.75,.05,1.);
  float keSea=.0055*(1.-ice), keLand=(.0010+.0040*cl01(soil/.7))*betaSoil;
  float ke=lf*keLand+(1.-lf)*keSea;
  float E=uMoi==1?ke*(1.+v10/8.)*max(0.,pws(tsC-8.)-Wlo):0.;
  float LE=LV*E/3600.;
  float H=hs*(tsC-t2a);
  float Cs=lf*(1.8e5+1.4e5*cl01(soil))+(1.-lf)*(ice>0.?4e6:2e7);
  float rel=(1.-lf)*(ice>0.?80.:23.);
  float tsNew=tsC;
  if(uLive==1) tsNew=tsC+uDt*(swn-5.3*(tsC-tsky)-H-LE+rel*(sstNow-tsC))/(Cs+uDt*(5.3+hs+rel));

  float P=0., convFrac=0., Pl=0., Pm=0., Pconv=0., Poro=0.;
  if(uMoi==1){
    float fCond=1.-exp(-(uLive==1?uDt:1800.)/1800.);
    float satL=max(0.,Wlo-.98*PWs)*fCond, satM=max(0.,Wmid-.98*PWm)*fCond;
    float liftL=max(0.,aDyn)*Wlo*cl01((rh-.42)/.45);
    float liftM=max(0.,aDyn)*Wmid*cl01((rhm-.4)/.5);
    float front=cl01((max(0.,aDyn)-2e-5)/8e-5);
    Poro=min(.28*Wlo,max(0.,.014*oroUp*Wlo*cl01((rh-.32)/.5)*(.55+.45*lf)));
    float deep0=cl01((cape-800.)/2000.), shallowEff=.15+.85*deep0;
    Pconv=min(.32*Wlo+.18*Wmid,max(0.,capeTrig*(.0035+.011*cl01((cape-250.)/2200.))*max(Wlo,.4)*shallowEff));
    float Pls=satL*(.55+.45*front)+.010*liftL*(.45+.55*instab)*(.7+.3*front);
    float Pms=satM*(.5+.5*front)+.008*liftM*(.35+.65*instab)*(.65+.35*front);
    Pl=min(.55*Wlo,max(0.,Pls+.70*Poro+.55*Pconv));
    Pm=min(.55*Wmid,max(0.,Pms+.30*Poro+.45*Pconv));
    P=Pl+Pm; convFrac=P>1e-6?cl01((Pconv+.25*instab*max(0.,aDyn)*.004)/P):0.;
  }
  float WloN=Wlo, WmidN=Wmid, snN=snow, soN=soil;
  if(uLive==1){
    if(uMoi==1){
      float blMix=.12*unstab*day, target=Wlo*.62+Wmid*.38, ex=blMix*(Wlo-target);
      float wL=max(0.,Wlo+E-Pl-ex), wM=max(0.,Wmid-Pm+ex);
      wM=max(0.,wM-.005*oroDn*wM*cl01((rhm-.28)/.5));
      WloN=wL; WmidN=wM;
    }else{WloN=Wlo+(.45*PWs-Wlo)*.1; WmidN=Wmid+(.25*PWm-Wmid)*.1;}
    float frz=cl01((1.5-T2)/3.);
    float prSnow=P*frz, prRain=P*(1.-frz);
    float sn=snow+prSnow*(uDt/3600.), melt=0.;
    if(T2>0.){melt=min(sn,(.015+.004*max(0.,swn)/100.)*T2*uDt/3600.); sn-=melt;}
    snN=lf>0.?max(0.,sn):0.;
    float so=soil+(prRain+melt-E)*uDt/(3600.*25.);
    float soilClim=.32+.28*cl01((58.-ala)/30.)+.12*cos(6.2831853*(doy-100.)/365.);
    if(lf>0.) so+=uDt*(soilClim-so)/(20.*86400.);
    soN=lf>0.?clamp(so,.05,1.):1.;
  }

  // heating → FF contribution for requested layer
  if(uOut>=10 && uOut<=14){
    float ff=0.;
    if(uLive==1 && j>0 && j<NY()-1){
      float swabs=uSol==1?.12*swin*(1.-.35*cld):0.;
      float deep=cl01((cape-800.)/2000.);
      float baro=1.+.32*float(uHemi)*cos(6.2831853*(doy-15.)/365.);
      int lev=uOut-10;
      for(int l=0;l<4;l++){
        float tkA = l==0?tka0:(l==1?tka1:(l==2?tka2:tka3));
        float tkB = l==0?tka1:(l==1?tka2:(l==2?tka3:tka4));
        float tLev=.5*(tkA+tkB); // top→bottom interfaces match uTR[l]
        float trad=uTR[l]-.32*baro*(ala-42.)-3.*float(uHemi)*cos(6.2831853*(doy-18.)/365.)-6.*cl01(float(l)/3.);
        float Hl=swabs*GR/(CPA*60000.)-7e-5*(tLev-trad)*(1.-.45*cld);
        if(l==3) Hl+=H*GR/(CPA*15000.)*(1.+.35*unstab*day);
        if(l==3 && lf>.4) Hl-=1.2e-5*stab*(1.-day);
        if(uMoi==1){
          float fcvL=(1.-deep)*uFCV[l]+deep*(l==0?.02:(l==1?.22:(l==2?.48:.28)));
          float wProf=uFLS[l]*(1.-convFrac)+fcvL*convFrac;
          Hl+=LV*P*wProf/(3600.*CPA*uMASSL[l]);
        }
        Hl=clamp(Hl,-3e-4,3e-4);
        float h=Hl/uKTK[l]*HEFF;
        if(lev==l) ff -= uCC[l*5+(l+1)]*h;
        if(lev==l+1) ff += uCC[(l+1)*5+l]*h;
      }
    }
    o=ff; return;
  }

  if(uOut==0){o=uLive==1?tsNew:tsC; return;}
  if(uOut==1){o=uLive==1?WloN:Wlo; return;}
  if(uOut==2){o=uLive==1?WmidN:Wmid; return;}
  if(uOut==3){o=uLive==1?snN:snow; return;}
  if(uOut==4){o=uLive==1?soN:soil; return;}
  // diagnostics x
  if(uOut==20){o=uLive==1?tsNew:tsC; return;} // ts
  if(uOut==21){o=(uLive==1?WloN:Wlo)+(uLive==1?WmidN:Wmid); return;} // pw
  if(uOut==22){o=P; return;}
  if(uOut==23){o=P*convFrac; return;}
  if(uOut==24){o=sdn; return;}
  if(uOut==25){o=cld; return;}
  if(uOut==26){o=uLive==1?snN:snow; return;}
  if(uOut==27){o=uLive==1?soN:soil; return;}
  if(uOut==28){o=uLive==1?WloN:Wlo; return;}
  if(uOut==29){o=uLive==1?WmidN:Wmid; return;}
  o=0.;
}`);

    P.qfromp = program(gl, C + `
uniform sampler2DArray uP; uniform sampler2D uQR; uniform float uCC[25]; uniform int uLayer;
void main(){
  ivec2 p=pix(); int i=p.x,j=p.y;
  if(j==0||j==NY()-1){o=texelFetch(uQR,ivec2(j,uLayer),0).r; return;}
  float c=texelFetch(uP,ivec3(p,uLayer),0).r;
  float lap=(F(uP,uLayer,i+1,j)+F(uP,uLayer,i-1,j)+F(uP,uLayer,i,j+1)+F(uP,uLayer,i,j-1)-4.*c)/(uD*uD);
  float sum=lap;
  for(int m=0;m<5;m++) sum+=uCC[uLayer*5+m]*texelFetch(uP,ivec3(p,m),0).r;
  o=sum;
}`);

    P.maxReduce = program(gl, C + `
uniform sampler2D uSrc; uniform ivec2 uSrcSize;
void main(){
  ivec2 p=pix();
  float m=0.;
  for(int dy=0;dy<2;dy++) for(int dx=0;dx<2;dx++){
    ivec2 q=p*2+ivec2(dx,dy);
    if(q.x<uSrcSize.x && q.y<uSrcSize.y) m=max(m, texelFetch(uSrc,q,0).r);
  }
  o=m;
}`);

    return P;
  }

  let LAST_ERR = null;
  function createContext() {
    const g = makeGL();
    if (!g) return null;
    const { gl } = g;
    let programs;
    try {
      programs = buildAll(gl);
    } catch (e) {
      LAST_ERR = String(e && e.message ? e.message : e);
      console.warn("WebGL shader build failed:", e);
      return null;
    }
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const fbo = gl.createFramebuffer();
    return { gl, programs, vao, fbo, canvas: g.canvas };
  }

  let SHARED = null;
  function shared() {
    if (SHARED === undefined) return null;
    if (SHARED) return SHARED;
    try {
      SHARED = createContext();
      if (!SHARED) {
        LAST_ERR = LAST_ERR || "WebGL2 float GPGPU unavailable";
        SHARED = undefined;
      }
    } catch (e) {
      LAST_ERR = String(e && e.stack ? e.stack : e);
      console.warn("WebGL init failed:", e);
      SHARED = undefined;
    }
    return SHARED || null;
  }

  function GpuModel() {
    this.ok = !!shared();
    this.S = null;
    this.meta = null;
    this.cfg = { sol: true, moi: true };
  }

  GpuModel.available = function () {
    return !!shared();
  };

  const U = (gl, p, name) => gl.getUniformLocation(p, name);

  GpuModel.prototype._bindDraw = function (layerTex, layer) {
    const ctx = shared();
    const { gl, fbo } = ctx;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, layerTex, 0, layer);
    gl.viewport(0, 0, this.meta.NX, this.meta.NY);
  };
  GpuModel.prototype._bindDraw2D = function (tex) {
    const ctx = shared();
    const { gl, fbo } = ctx;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, this.meta.NX, this.meta.NY);
  };
  GpuModel.prototype._draw = function (prog) {
    const ctx = shared();
    const { gl, vao } = ctx;
    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  GpuModel.prototype._setCommon = function (prog) {
    const { gl } = shared();
    const m = this.meta;
    gl.uniform2i(U(gl, prog, "uSize"), m.NX, m.NY);
    gl.uniform1f(U(gl, prog, "uD"), m.D);
    gl.uniform1i(U(gl, prog, "uHemi"), m.HEMI);
    gl.uniform1f(U(gl, prog, "uLatS"), m.latS != null ? m.latS : (m.HEMI > 0 ? 0 : -80));
    gl.uniform1f(U(gl, prog, "uLatN"), m.latN != null ? m.latN : (m.HEMI > 0 ? 80 : 0));
    gl.uniform1f(U(gl, prog, "uLon0"), m.lon0 != null ? m.lon0 : 0);
    gl.uniform1f(U(gl, prog, "uDLon"), m.dLon != null ? m.dLon : 360);
    gl.uniform1i(U(gl, prog, "uPeriodic"), m.periodic != null ? m.periodic : 1);
  };
  GpuModel.prototype._bindTexArray = function (prog, name, tex, unit) {
    const { gl } = shared();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.uniform1i(U(gl, prog, name), unit);
  };
  GpuModel.prototype._bindTex = function (prog, name, tex, unit) {
    const { gl } = shared();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(U(gl, prog, name), unit);
  };

  GpuModel.prototype._asF32 = function (field) {
    if (field instanceof Float32Array) return field;
    const o = new Float32Array(field.length);
    o.set(field);
    return o;
  };
  GpuModel.prototype._uploadLayer = function (texArr, layer, field) {
    const { gl } = shared();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texArr);
    gl.texSubImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      0,
      0,
      layer,
      this.meta.NX,
      this.meta.NY,
      1,
      gl.RED,
      gl.FLOAT,
      this._asF32(field)
    );
  };

  GpuModel.prototype._uploadPlane = function (tex, field) {
    const { gl } = shared();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.meta.NX, this.meta.NY, gl.RED, gl.FLOAT, this._asF32(field));
  };

  GpuModel.prototype._readLayer = function (texArr, layer, out) {
    const { gl, fbo, programs } = shared();
    const m = this.meta;
    // Draw layer to a 2D RGBA32F target then read — R32F readPixels is not always allowed.
    if (!this._readTex) {
      this._readTex = tex2DRGBA(gl, m.NX, m.NY, null);
      this._readBuf = new Float32Array(m.NX * m.NY * 4);
      this._readScratch = new Float32Array(m.NX * m.NY);
    }
    const prog = programs.copy;
    gl.useProgram(prog);
    this._setCommon(prog);
    this._bindTexArray(prog, "uSrc", texArr, 0);
    gl.uniform1i(U(gl, prog, "uLayer"), layer);
    // copy outputs float o — need RGBA target. Create a pack program? Simpler: use R32F FBO and read via RGBA blit pack.

    // Pack R into RGBA by rewriting copy to RGBA out — use dedicated readback FBO with R32F and gl.readPixels RED if supported.
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texArr, 0, layer);
    // Can't read from texture array attachment easily on all drivers — draw to 2D RGBA.
    const pack = this._packProg || (this._packProg = program(gl, `#version 300 es
precision highp float; precision highp sampler2DArray;
in vec2 vUv; out vec4 o;
uniform sampler2DArray uSrc; uniform int uLayer;
void main(){ float r=texelFetch(uSrc,ivec3(ivec2(gl_FragCoord.xy),uLayer),0).r; o=vec4(r,0,0,1); }`));
    gl.useProgram(pack);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texArr);
    gl.uniform1i(U(gl, pack, "uSrc"), 0);
    gl.uniform1i(U(gl, pack, "uLayer"), layer);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._readTex, 0);
    gl.viewport(0, 0, m.NX, m.NY);
    gl.bindVertexArray(shared().vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, m.NX, m.NY, gl.RGBA, gl.FLOAT, this._readBuf);
    for (let i = 0; i < m.N; i++) out[i] = this._readBuf[i * 4];
  };

  GpuModel.prototype._read2D = function (tex, out) {
    const { gl, fbo } = shared();
    const m = this.meta;
    if (!this._readTex) {
      this._readTex = tex2DRGBA(gl, m.NX, m.NY, null);
      this._readBuf = new Float32Array(m.NX * m.NY * 4);
    }
    const pack = this._pack2D || (this._pack2D = program(gl, `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 vUv; out vec4 o; uniform sampler2D uSrc;
void main(){ float r=texelFetch(uSrc,ivec2(gl_FragCoord.xy),0).r; o=vec4(r,0,0,1); }`));
    gl.useProgram(pack);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(U(gl, pack, "uSrc"), 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._readTex, 0);
    gl.viewport(0, 0, m.NX, m.NY);
    gl.bindVertexArray(shared().vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, m.NX, m.NY, gl.RGBA, gl.FLOAT, this._readBuf);
    for (let i = 0; i < m.N; i++) out[i] = this._readBuf[i * 4];
  };

  GpuModel.prototype._ensureReadTargets = function () {
    const { gl } = shared();
    const m = this.meta;
    if (!this._readTex) {
      this._readTex = tex2DRGBA(gl, m.NX, m.NY, null);
      this._readBuf = new Float32Array(m.NX * m.NY * 4);
    }
  };

  // Pack up to 4 array layers into RGBA and read once (big win at high res).
  GpuModel.prototype._readLayers4 = function (texArr, layers, outs) {
    const { gl, fbo } = shared();
    const m = this.meta;
    this._ensureReadTargets();
    const pack4 =
      this._pack4Prog ||
      (this._pack4Prog = program(
        gl,
        `#version 300 es
precision highp float; precision highp sampler2DArray;
in vec2 vUv; out vec4 o;
uniform sampler2DArray uSrc; uniform ivec4 uLayers;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  float r=uLayers.x>=0?texelFetch(uSrc,ivec3(p,uLayers.x),0).r:0.;
  float g=uLayers.y>=0?texelFetch(uSrc,ivec3(p,uLayers.y),0).r:0.;
  float b=uLayers.z>=0?texelFetch(uSrc,ivec3(p,uLayers.z),0).r:0.;
  float a=uLayers.w>=0?texelFetch(uSrc,ivec3(p,uLayers.w),0).r:0.;
  o=vec4(r,g,b,a);
}`
      ));
    const L = [-1, -1, -1, -1];
    for (let i = 0; i < layers.length && i < 4; i++) L[i] = layers[i];
    gl.useProgram(pack4);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texArr);
    gl.uniform1i(U(gl, pack4, "uSrc"), 0);
    gl.uniform4i(U(gl, pack4, "uLayers"), L[0], L[1], L[2], L[3]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._readTex, 0);
    gl.viewport(0, 0, m.NX, m.NY);
    gl.bindVertexArray(shared().vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, m.NX, m.NY, gl.RGBA, gl.FLOAT, this._readBuf);
    const n = m.N;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      if (outs[0]) outs[0][i] = this._readBuf[o];
      if (outs[1]) outs[1][i] = this._readBuf[o + 1];
      if (outs[2]) outs[2][i] = this._readBuf[o + 2];
      if (outs[3]) outs[3][i] = this._readBuf[o + 3];
    }
  };

  GpuModel.prototype._readArrayAll = function (texArr, depth, dst) {
    const N = this.meta.N;
    for (let base = 0; base < depth; base += 4) {
      const layers = [];
      const outs = [];
      for (let k = 0; k < 4 && base + k < depth; k++) {
        layers.push(base + k);
        outs.push(dst.subarray((base + k) * N, (base + k + 1) * N));
      }
      this._readLayers4(texArr, layers, outs);
    }
  };

  GpuModel.prototype.setup = function (opts) {
    // opts from host after setupGrid: need NX,NY,D,HEMI,OMM,RTM,WN,VI,VV,MU,CC,QR,TOP,LF,SSTC0,OGX,OGY, constants
    const ctx = shared();
    if (!ctx) throw new Error("WebGL2 unavailable");
    const { gl } = ctx;
    const m = (this.meta = {
      NX: opts.NX,
      NY: opts.NY,
      N: opts.NX * opts.NY,
      D: opts.D,
      HEMI: opts.HEMI,
      latS: opts.latS != null ? opts.latS : (opts.HEMI > 0 ? 0 : -80),
      latN: opts.latN != null ? opts.latN : (opts.HEMI > 0 ? 80 : 0),
      lon0: opts.lon0 != null ? opts.lon0 : 0,
      dLon: opts.dLon != null ? opts.dLon : 360,
      periodic: opts.periodic != null ? opts.periodic : 1,
      OMM: opts.OMM,
      RTM: opts.RTM,
      WN: opts.WN,
      MU: opts.MU,
      VI: opts.VI,
      VV: opts.VV,
      CC: opts.CC,
      startDoy: opts.startDoy || 317,
      KTK: opts.KTK,
      TR: opts.TR,
      PIK: opts.PIK,
      ZREF: opts.ZREF,
      PL: opts.PL,
      MASSL: opts.MASSL,
      FLS: opts.FLS,
      FCV: opts.FCV,
      NU: opts.NU != null ? opts.NU : 1.1e5,
      NU4: opts.NU4 != null ? opts.NU4 : 4.5e14,
    });
    this.time = 0;
    const { NX, NY, N } = m;
    // destroy old
    if (this.gpu) {
      for (const v of Object.values(this.gpu)) {
        if (Array.isArray(v)) {
          for (const item of v) {
            const tex = item && item.tex;
            if (tex) gl.deleteTexture(tex);
          }
        } else if (v) {
          try { gl.deleteTexture(v); } catch (_) {}
        }
      }
    }
    const g = (this.gpu = {});
    g.z = texArray(gl, NX, NY, 10);
    g.zTmp = texArray(gl, NX, NY, 10);
    g.p = texArray(gl, NX, NY, 5);
    g.pm = texArray(gl, NX, NY, 5);
    g.pmTmp = texArray(gl, NX, NY, 5);
    g.qm = texArray(gl, NX, NY, 5);
    g.k1 = texArray(gl, NX, NY, 5);
    g.k2 = texArray(gl, NX, NY, 5);
    g.k3 = texArray(gl, NX, NY, 5);
    g.jq = texArray(gl, NX, NY, 5);
    g.lz = texArray(gl, NX, NY, 5);
    g.l4 = texArray(gl, NX, NY, 5);
    g.ff = texArray(gl, NX, NY, 5);
    g.qz = texArray(gl, NX, NY, 5);
    g.q = tex2D(gl, NX, NY);
    g.lp = tex2D(gl, NX, NY);
    g.cfl = tex2D(gl, NX, NY);
    g.x = texArray(gl, NX, NY, 10);
    // Pyramid for GPU max-reduce CFL (avoids full-grid readback).
    g.cflPyr = [];
    {
      let w = NX, h = NY;
      while (w > 1 || h > 1) {
        w = Math.max(1, (w + 1) >> 1);
        h = Math.max(1, (h + 1) >> 1);
        g.cflPyr.push({ tex: tex2D(gl, w, h), w, h });
      }
    }
    g.top = tex2D(gl, NX, NY, opts.TOP);
    g.lf = tex2D(gl, NX, NY, opts.LF);
    g.sst0 = tex2D(gl, NX, NY, opts.SSTC0);
    g.ogx = tex2D(gl, NX, NY, opts.OGX);
    g.ogy = tex2D(gl, NX, NY, opts.OGY);
    // QR as NY x 5 texture: x=j, y=level
    const qr = new Float32Array(NY * 5);
    for (let k = 0; k < 5; k++) for (let j = 0; j < NY; j++) qr[k * NY + j] = opts.QR[k][j];
    g.qr = tex2D(gl, NY, 5, qr);
    // Zero-fill dynamic fields — uninitialised float textures read as NaN and poison SOR.
    const zeros = new Float32Array(N);
    for (const [tex, depth] of [
      [g.z, 10],
      [g.zTmp, 10],
      [g.p, 5],
      [g.pm, 5],
      [g.pmTmp, 5],
      [g.qm, 5],
      [g.k1, 5],
      [g.k2, 5],
      [g.k3, 5],
      [g.jq, 5],
      [g.lz, 5],
      [g.l4, 5],
      [g.ff, 5],
      [g.qz, 5],
      [g.x, 10],
    ]) {
      for (let layer = 0; layer < depth; layer++) this._uploadLayer(tex, layer, zeros);
    }
    this._uploadPlane(g.q, zeros);
    this._uploadPlane(g.lp, zeros);
    this._uploadPlane(g.cfl, zeros);
    // scratch CPU mirrors for out()
    this.cpu = {
      z: new Float32Array(10 * N),
      p: new Float32Array(5 * N),
      q: new Float32Array(N),
      x: new Float32Array(10 * N),
    };
    this._readTex = null;
    this._cflScratch = null;
    this._cflReadTex = null;
    this._cflOne = null;
    this._diagReady = false;
    this._zero = zeros;
    return this;
  };

  GpuModel.prototype.uploadState = function (z, p, time) {
    const m = this.meta;
    const N = m.N;
    this.time = time || 0;
    for (let k = 0; k < 10; k++) this._uploadLayer(this.gpu.z, k, z.subarray(k * N, (k + 1) * N));
    if (p) for (let k = 0; k < 5; k++) this._uploadLayer(this.gpu.p, k, p.subarray(k * N, (k + 1) * N));
    this.cpu.z.set(z);
    if (p) this.cpu.p.set(p);
  };

  GpuModel.prototype.solve = function (tol) {
    const ctx = shared();
    const { gl, programs: P } = ctx;
    const m = this.meta;
    const dd = m.D * m.D;
    const lt = Math.log(tol);
    // z → qm
    for (let mode = 0; mode < 5; mode++) {
      const prog = P.zToQm;
      gl.useProgram(prog);
      this._setCommon(prog);
      this._bindTexArray(prog, "uZ", this.gpu.z, 0);
      gl.uniform1fv(U(gl, prog, "uVI"), m.VI);
      gl.uniform1f(U(gl, prog, "uDD"), dd);
      gl.uniform1i(U(gl, prog, "uMode"), mode);
      this._bindDraw(this.gpu.qm, mode);
      this._draw(prog);
    }
    // SOR per mode
    for (let mode = 0; mode < 5; mode++) {
      const om = m.OMM[mode];
      const A = 1 - om;
      const B = om / (4 + m.MU[mode] * dd);
      const its = Math.max(1, Math.ceil(lt / Math.log(m.RTM[mode])));
      const prog = P.sor;
      for (let it = 0; it < its; it++) {
        for (let phase = 0; phase < 2; phase++) {
          gl.useProgram(prog);
          this._setCommon(prog);
          this._bindTexArray(prog, "uPm", this.gpu.pm, 0);
          this._bindTexArray(prog, "uQm", this.gpu.qm, 1);
          gl.uniform1i(U(gl, prog, "uMode"), mode);
          gl.uniform1i(U(gl, prog, "uPhase"), phase);
          gl.uniform1f(U(gl, prog, "uA"), A);
          gl.uniform1f(U(gl, prog, "uB"), B);
          gl.uniform1f(U(gl, prog, "uWN"), m.WN[mode]);
          this._bindDraw(this.gpu.pmTmp, mode);
          this._draw(prog);
          // copy pmTmp[mode] → pm[mode]
          gl.useProgram(P.copy);
          this._setCommon(P.copy);
          this._bindTexArray(P.copy, "uSrc", this.gpu.pmTmp, 0);
          gl.uniform1i(U(gl, P.copy, "uLayer"), mode);
          this._bindDraw(this.gpu.pm, mode);
          this._draw(P.copy);
        }
      }
    }
    // pm → p
    for (let lev = 0; lev < 5; lev++) {
      const prog = P.pmToP;
      gl.useProgram(prog);
      this._setCommon(prog);
      this._bindTexArray(prog, "uPm", this.gpu.pm, 0);
      gl.uniform1fv(U(gl, prog, "uVV"), m.VV);
      gl.uniform1i(U(gl, prog, "uLev"), lev);
      this._bindDraw(this.gpu.p, lev);
      this._draw(prog);
    }
  };

  GpuModel.prototype._laplTo = function (srcArr, layer, dstArr, dstLayer) {
    const { gl, programs: P } = shared();
    gl.useProgram(P.lapl);
    this._setCommon(P.lapl);
    this._bindTexArray(P.lapl, "uSrc", srcArr, 0);
    gl.uniform1i(U(gl, P.lapl, "uLayer"), layer);
    this._bindDraw(dstArr, dstLayer);
    this._draw(P.lapl);
  };

  GpuModel.prototype.tend = function (dstK, skipSolve) {
    const { gl, programs: P } = shared();
    if (!skipSolve) this.solve(0.07);
    // QZ = z + TOP on top level; jac(p,qz); lapl(z); lapl(lz)
    for (let k = 0; k < 5; k++) {
      gl.useProgram(P.addTop);
      this._setCommon(P.addTop);
      this._bindTexArray(P.addTop, "uZ", this.gpu.z, 0);
      this._bindTex(P.addTop, "uTop", this.gpu.top, 1);
      gl.uniform1i(U(gl, P.addTop, "uLayer"), k);
      gl.uniform1i(U(gl, P.addTop, "uIsTop"), k === 4 ? 1 : 0);
      this._bindDraw(this.gpu.qz, k);
      this._draw(P.addTop);

      gl.useProgram(P.jac);
      this._setCommon(P.jac);
      this._bindTexArray(P.jac, "uA", this.gpu.p, 0);
      this._bindTexArray(P.jac, "uB", this.gpu.qz, 1);
      gl.uniform1i(U(gl, P.jac, "uLa"), k);
      gl.uniform1i(U(gl, P.jac, "uLb"), k);
      this._bindDraw(this.gpu.jq, k);
      this._draw(P.jac);

      this._laplTo(this.gpu.z, k, this.gpu.lz, k);
      this._laplTo(this.gpu.lz, k, this.gpu.l4, k);
    }
    // LP = lapl(p[top]) into its own 2D target — do not touch lz[] (needed by tend).
    {
      gl.useProgram(P.lapl);
      this._setCommon(P.lapl);
      this._bindTexArray(P.lapl, "uSrc", this.gpu.p, 0);
      gl.uniform1i(U(gl, P.lapl, "uLayer"), 4);
      this._bindDraw2D(this.gpu.lp);
      this._draw(P.lapl);
    }
    // copy jq layer 2 → q
    {
      gl.useProgram(P.copy);
      this._setCommon(P.copy);
      this._bindTexArray(P.copy, "uSrc", this.gpu.jq, 0);
      gl.uniform1i(U(gl, P.copy, "uLayer"), 2);
      this._bindDraw2D(this.gpu.q);
      this._draw(P.copy);
    }
    // tend into dstK
    for (let k = 0; k < 5; k++) {
      const prog = P.tend;
      gl.useProgram(prog);
      this._setCommon(prog);
      this._bindTexArray(prog, "uZ", this.gpu.z, 0);
      this._bindTexArray(prog, "uP", this.gpu.p, 1);
      this._bindTexArray(prog, "uJQ", this.gpu.jq, 2);
      this._bindTexArray(prog, "uLZ", this.gpu.lz, 3);
      this._bindTexArray(prog, "uL4", this.gpu.l4, 4);
      this._bindTexArray(prog, "uFF", this.gpu.ff, 5);
      this._bindTex(prog, "uLP", this.gpu.lp, 6);
      this._bindTex(prog, "uLF", this.gpu.lf, 7);
      this._bindTex(prog, "uQR", this.gpu.qr, 8);
      gl.uniform1i(U(gl, prog, "uLayer"), k);
      gl.uniform1i(U(gl, prog, "uIsTop"), k === 4 ? 1 : 0);
      gl.uniform1f(U(gl, prog, "uBeta"), 1.62e-11);
      gl.uniform1f(U(gl, prog, "uRF"), 1.8e-6);
      gl.uniform1f(U(gl, prog, "uRE"), 5.5e-6);
      gl.uniform1f(U(gl, prog, "uNU"), this.meta.NU);
      gl.uniform1f(U(gl, prog, "uNU4"), this.meta.NU4);
      gl.uniform1f(U(gl, prog, "uTAU"), 3.5 * 86400);
      gl.uniform1f(U(gl, prog, "uLAT1"), Math.abs(this.meta.latN != null ? this.meta.latN : 80));
      gl.uniform1f(U(gl, prog, "uTime"), this.time || 0);
      gl.uniform1f(U(gl, prog, "uStartDoy"), this.meta.startDoy || 317);
      this._bindDraw(dstK, k);
      this._draw(prog);
    }
  };

  GpuModel.prototype._ensureBase = function () {
    const { gl } = shared();
    if (!this.gpu.zBase) this.gpu.zBase = texArray(gl, this.meta.NX, this.meta.NY, 5);
  };

  GpuModel.prototype._copyZLevels = function (src, dst, nLayers) {
    const { programs: P } = shared();
    for (let k = 0; k < nLayers; k++) {
      shared().gl.useProgram(P.copy);
      this._setCommon(P.copy);
      this._bindTexArray(P.copy, "uSrc", src, 0);
      shared().gl.uniform1i(U(shared().gl, P.copy, "uLayer"), k);
      this._bindDraw(dst, k);
      this._draw(P.copy);
    }
  };

  GpuModel.prototype.sub = function (dt) {
    const { gl, programs: P } = shared();
    this._ensureBase();
    // save z0..4
    this._copyZLevels(this.gpu.z, this.gpu.zBase, 5);
    this.tend(this.gpu.k1, true);
    for (let k = 0; k < 5; k++) {
      gl.useProgram(P.rkBlend);
      this._setCommon(P.rkBlend);
      this._bindTexArray(P.rkBlend, "uZ0", this.gpu.zBase, 0);
      this._bindTexArray(P.rkBlend, "uK1", this.gpu.k1, 1);
      this._bindTexArray(P.rkBlend, "uK2", this.gpu.k1, 2);
      this._bindTexArray(P.rkBlend, "uK3", this.gpu.k1, 3);
      gl.uniform1i(U(gl, P.rkBlend, "uLayer"), k);
      gl.uniform1i(U(gl, P.rkBlend, "uStage"), 0);
      gl.uniform1f(U(gl, P.rkBlend, "uDt"), dt);
      this._bindDraw(this.gpu.z, k);
      this._draw(P.rkBlend);
    }
    this.tend(this.gpu.k2, false);
    for (let k = 0; k < 5; k++) {
      gl.useProgram(P.rkBlend);
      this._setCommon(P.rkBlend);
      this._bindTexArray(P.rkBlend, "uZ0", this.gpu.zBase, 0);
      this._bindTexArray(P.rkBlend, "uK1", this.gpu.k1, 1);
      this._bindTexArray(P.rkBlend, "uK2", this.gpu.k2, 2);
      this._bindTexArray(P.rkBlend, "uK3", this.gpu.k1, 3);
      gl.uniform1i(U(gl, P.rkBlend, "uLayer"), k);
      gl.uniform1i(U(gl, P.rkBlend, "uStage"), 1);
      gl.uniform1f(U(gl, P.rkBlend, "uDt"), dt);
      this._bindDraw(this.gpu.z, k);
      this._draw(P.rkBlend);
    }
    this.tend(this.gpu.k3, false);
    for (let k = 0; k < 5; k++) {
      gl.useProgram(P.rkBlend);
      this._setCommon(P.rkBlend);
      this._bindTexArray(P.rkBlend, "uZ0", this.gpu.zBase, 0);
      this._bindTexArray(P.rkBlend, "uK1", this.gpu.k1, 1);
      this._bindTexArray(P.rkBlend, "uK2", this.gpu.k2, 2);
      this._bindTexArray(P.rkBlend, "uK3", this.gpu.k3, 3);
      gl.uniform1i(U(gl, P.rkBlend, "uLayer"), k);
      gl.uniform1i(U(gl, P.rkBlend, "uStage"), 2);
      gl.uniform1f(U(gl, P.rkBlend, "uDt"), dt);
      this._bindDraw(this.gpu.z, k);
      this._draw(P.rkBlend);
    }
    this.solve(0.07);
  };

  GpuModel.prototype._bindDrawSized = function (tex, w, h) {
    const ctx = shared();
    const { gl, fbo } = ctx;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, w, h);
  };

  GpuModel.prototype.cfl = function () {
    const { gl, programs: P } = shared();
    const m = this.meta;
    gl.useProgram(P.cflCell);
    this._setCommon(P.cflCell);
    this._bindTexArray(P.cflCell, "uP", this.gpu.p, 0);
    this._bindDraw2D(this.gpu.cfl);
    this._draw(P.cflCell);
    // Hierarchical GPU max — only the final 1×1 (or tiny) texel is read back.
    let src = this.gpu.cfl, sw = m.NX, sh = m.NY;
    const pyr = this.gpu.cflPyr || [];
    for (let i = 0; i < pyr.length; i++) {
      const { tex, w, h } = pyr[i];
      gl.useProgram(P.maxReduce);
      // Override viewport size for the reduce destination while keeping grid meta intact.
      gl.uniform2i(U(gl, P.maxReduce, "uSize"), w, h);
      gl.uniform1f(U(gl, P.maxReduce, "uD"), m.D);
      gl.uniform1i(U(gl, P.maxReduce, "uHemi"), m.HEMI);
      this._bindTex(P.maxReduce, "uSrc", src, 0);
      gl.uniform2i(U(gl, P.maxReduce, "uSrcSize"), sw, sh);
      this._bindDrawSized(tex, w, h);
      this._draw(P.maxReduce);
      src = tex; sw = w; sh = h;
    }
    const one = this._cflOne || (this._cflOne = new Float32Array(1));
    // Pack tiny result through existing 2D reader path (RGBA) without allocating full grid.
    if (!this._cflReadTex) {
      this._cflReadTex = tex2DRGBA(gl, 1, 1, null);
      this._cflReadBuf = new Float32Array(4);
    }
    const pack = this._pack2D || (this._pack2D = program(gl, `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 vUv; out vec4 o; uniform sampler2D uSrc;
void main(){ float r=texelFetch(uSrc,ivec2(gl_FragCoord.xy),0).r; o=vec4(r,0,0,1); }`));
    const { fbo } = shared();
    gl.useProgram(pack);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src);
    gl.uniform1i(U(gl, pack, "uSrc"), 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._cflReadTex, 0);
    gl.viewport(0, 0, 1, 1);
    gl.bindVertexArray(shared().vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, this._cflReadBuf);
    return this._cflReadBuf[0] || 0;
  };

  GpuModel.prototype.physics = function (dt, opts) {
    const { gl, programs: P } = shared();
    const live = dt > 0 ? 1 : 0;
    const outs = [
      [0, 5],
      [1, 6],
      [2, 7],
      [3, 8],
      [4, 9],
    ]; // uOut → z layer
    const runOut = (uOut, destTex, destLayer, isArray) => {
      const prog = P.physics;
      gl.useProgram(prog);
      this._setCommon(prog);
      this._bindTexArray(prog, "uZ", this.gpu.z, 0);
      this._bindTexArray(prog, "uP", this.gpu.p, 1);
      this._bindTex(prog, "uQ", this.gpu.q, 2);
      this._bindTex(prog, "uLF", this.gpu.lf, 3);
      this._bindTex(prog, "uSST0", this.gpu.sst0, 4);
      this._bindTex(prog, "uOGX", this.gpu.ogx, 5);
      this._bindTex(prog, "uOGY", this.gpu.ogy, 6);
      gl.uniform1fv(U(gl, prog, "uCC"), this.meta.CC);
      gl.uniform1fv(U(gl, prog, "uKTK"), this.meta.KTK);
      gl.uniform1f(U(gl, prog, "uTime"), this.time);
      gl.uniform1f(U(gl, prog, "uStartDoy"), this.meta.startDoy);
      gl.uniform1f(U(gl, prog, "uDt"), dt);
      gl.uniform1i(U(gl, prog, "uSol"), this.cfg.sol ? 1 : 0);
      gl.uniform1i(U(gl, prog, "uMoi"), this.cfg.moi ? 1 : 0);
      gl.uniform1i(U(gl, prog, "uLive"), live);
      gl.uniform1i(U(gl, prog, "uOut"), uOut);
      gl.uniform1fv(U(gl, prog, "uTR"), this.meta.TR);
      gl.uniform1fv(U(gl, prog, "uPIK"), this.meta.PIK);
      gl.uniform1fv(U(gl, prog, "uZREF"), this.meta.ZREF);
      gl.uniform1f(U(gl, prog, "uF0ABS"), 1.03e-4);
      gl.uniform1f(U(gl, prog, "uG"), 9.81);
      gl.uniform1fv(U(gl, prog, "uPL"), this.meta.PL);
      gl.uniform1fv(U(gl, prog, "uMASSL"), this.meta.MASSL);
      gl.uniform1fv(U(gl, prog, "uFLS"), this.meta.FLS);
      gl.uniform1fv(U(gl, prog, "uFCV"), this.meta.FCV);
      if (isArray) this._bindDraw(destTex, destLayer);
      else this._bindDraw2D(destTex);
      this._draw(prog);
    };
    // Clear FF on GPU (no CPU zero upload), then write heating layers when live.
    for (let k = 0; k < 5; k++) {
      this._bindDraw(this.gpu.ff, k);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    if (live) for (let k = 0; k < 5; k++) runOut(10 + k, this.gpu.ff, k, true);
    // surface fields → zTmp first then copy to z (avoid read/write hazard)
    for (const [uOut, layer] of outs) runOut(uOut, this.gpu.zTmp, layer, true);
    for (const [, layer] of outs) {
      gl.useProgram(P.copy);
      this._setCommon(P.copy);
      this._bindTexArray(P.copy, "uSrc", this.gpu.zTmp, 0);
      gl.uniform1i(U(gl, P.copy, "uLayer"), layer);
      this._bindDraw(this.gpu.z, layer);
      this._draw(P.copy);
    }
    // Diagnostics stay on the GPU until download* — skip entirely for mid-batch hours.
    const needDiag = !opts || opts.needDiag !== false;
    if (needDiag) {
      for (let d = 0; d < 10; d++) runOut(20 + d, this.gpu.x, d, true);
      this._diagReady = true;
    }
  };

  GpuModel.prototype.step = function (opts) {
    const needDiag = !opts || opts.needDiag !== false;
    this.physics(3600, { needDiag });
    let cf = this.cfl();
    if (cf > 160) {
      const damp = Math.min(0.18, (cf - 160) / 800);
      for (let k = 0; k < 5; k++) this._laplTo(this.gpu.z, k, this.gpu.lz, k);
      const { gl, programs: P } = shared();
      for (let k = 0; k < 5; k++) {
        gl.useProgram(P.damp);
        this._setCommon(P.damp);
        this._bindTexArray(P.damp, "uZ", this.gpu.z, 0);
        this._bindTexArray(P.damp, "uLZ", this.gpu.lz, 1);
        gl.uniform1i(U(gl, P.damp, "uLayer"), k);
        gl.uniform1f(U(gl, P.damp, "uDamp"), damp);
        this._bindDraw(this.gpu.zTmp, k);
        this._draw(P.damp);
      }
      this._copyZLevels(this.gpu.zTmp, this.gpu.z, 5);
      this.solve(0.07);
      cf = this.cfl();
    }
    // Same CFL criterion as CPU; higher ceiling lets fine grids stay stable without changing physics.
    const dref = 120e3;
    const cflFac = this.meta.D < dref ? 1.0 : 1.15;
    const ns = Math.min(128, Math.max(1, Math.ceil((cf * 3600) / (cflFac * this.meta.D))));
    for (let i = 0; i < ns; i++) this.sub(3600 / ns);
    this.time += 1;
    return ns;
  };

  GpuModel.prototype.stepN = function (n) {
    n = n | 0;
    if (n <= 0) return 0;
    let total = 0;
    for (let i = 0; i < n - 1; i++) total += this.step({ needDiag: false });
    total += this.step({ needDiag: true });
    return total;
  };

  GpuModel.prototype._pullDiag = function () {
    if (!this._diagReady) this.physics(0, { needDiag: true });
    this._readArrayAll(this.gpu.x, 10, this.cpu.x);
    this._diagReady = false;
  };

  GpuModel.prototype._handoffCpu = function () {
    const N = this.meta.N;
    const out = { p: this.cpu.p, q: this.cpu.q, x: this.cpu.x, z: this.cpu.z, time: this.time };
    this.cpu = {
      z: new Float32Array(10 * N),
      p: new Float32Array(5 * N),
      q: new Float32Array(N),
      x: new Float32Array(10 * N),
    };
    return out;
  };

  GpuModel.prototype.downloadLight = function () {
    const N = this.meta.N;
    this._readArrayAll(this.gpu.p, 5, this.cpu.p);
    this._read2D(this.gpu.q, this.cpu.q);
    this._pullDiag();
    const o = this._handoffCpu();
    return { p: o.p, q: o.q, x: o.x, time: o.time };
  };

  GpuModel.prototype.download = function () {
    this._readArrayAll(this.gpu.z, 10, this.cpu.z);
    this._readArrayAll(this.gpu.p, 5, this.cpu.p);
    this._read2D(this.gpu.q, this.cpu.q);
    this._pullDiag();
    const o = this._handoffCpu();
    return { p: o.p, q: o.q, x: o.x, z: o.z, time: o.time };
  };

  GpuModel.prototype.getz = function () {
    this._readArrayAll(this.gpu.z, 10, this.cpu.z);
    const z = this.cpu.z;
    this.cpu.z = new Float32Array(10 * this.meta.N);
    return z;
  };

  global.OWSGpu = {
    GpuModel,
    available: () => GpuModel.available(),
    lastError: () => LAST_ERR,
  };
})(typeof self !== "undefined" ? self : globalThis);
