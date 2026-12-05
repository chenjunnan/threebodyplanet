export const cloudNoiseGLSL=`
float cloudHash(vec3 p){
 p=fract(p*.1031);p+=dot(p,p.yzx+33.33);return fract((p.x+p.y)*p.z);
}
float cloudNoise(vec3 p){
 vec3 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
 return mix(mix(mix(cloudHash(i),cloudHash(i+vec3(1,0,0)),f.x),
                mix(cloudHash(i+vec3(0,1,0)),cloudHash(i+vec3(1,1,0)),f.x),f.y),
            mix(mix(cloudHash(i+vec3(0,0,1)),cloudHash(i+vec3(1,0,1)),f.x),
                mix(cloudHash(i+vec3(0,1,1)),cloudHash(i+vec3(1)),f.x),f.y),f.z);
}
float cloudFbm(vec3 p){
 return .57*cloudNoise(p)+.28*cloudNoise(p*2.11+17.)+.15*cloudNoise(p*4.23-11.);
}
`;
