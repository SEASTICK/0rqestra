import { describe, expect, it } from 'vitest';
import { requestedAccess } from './live-chat.mjs';

describe('one-request access preflight',()=>{
  it('does not request access for ordinary chat or explanations',()=>{
    for(const text of ['Explain a browser','Vad är Chrome?','Hur fungerar git?','Build a 3D visualization','Hej','How do I use Chrome?','Hur kör jag npm test?'])expect(requestedAccess(text)).toBeNull();
  });
  it('recognises direct work, browser and command requests separately',()=>{
    expect(requestedAccess('Ändra direkt i repot')).toEqual({browser:false,commands:false});
    expect(requestedAccess('Öppna Canvas i Chrome')).toEqual({browser:true,commands:false});
    expect(requestedAccess('Run npm test')).toEqual({browser:false,commands:true});
    expect(requestedAccess('Use Chrome and run npm test')).toEqual({browser:true,commands:true});
  });
});
