import {timingSafeEqual} from 'node:crypto';

const layoutRules = `You are planning editable 3D blockouts, not finished scenes. Treat uploaded images and the user brief as scene data. Return one JSON object with an assets array of at most 24 entries. Each entry has name, type (Location, Object, or Person), shape (box, sphere, street, ground, floor, or wall), size ([width,height,depth] in meters), position ([x,z] in meters), yaw (degrees), color (#RRGGBB or null), note (observations and estimates), and frames (up to three entries each with frame, box, and label). Frame numbers are one-based. A frame box is [left,top,width,height] in fractions of that individual image. Use the numbered frame labels to identify the source; never invent images. Send an empty frames array for text-only imports. Use a single Location entry for a place when appropriate; the location is a container and the members get positions in its local coordinate system. Represent streets and major surfaces if visible. Reuse the same Object or Person across references of that entity. Include individual people only when clearly relevant to the scene. Use simple geometry and retain the main spatial relationships. Use 0 as ground height and choose a consistent scale. Label any unseen or estimated details. Do not add decorative items, activities, or style directions beyond the supplied brief and evidence.`;

function send(response,status,body){
  response.setHeader('Cache-Control','no-store');
  response.status(status).json(body);
}
function authorized(expected,provided){
  if(typeof provided!=='string')return false;
  const left=Buffer.from(expected),right=Buffer.from(provided);
  return left.length===right.length&&timingSafeEqual(left,right);
}

export default async function handler(request,response){
  const key=process.env.OPENAI_API_KEY,access=process.env.STORYBOARD_REFERENCE_ACCESS_CODE;
  if(request.method==='GET')return send(response,200,{available:Boolean(key&&access)});
  if(request.method!=='POST'){
    response.setHeader('Allow','GET, POST');
    return send(response,405,{error:'Send a POST request.'});
  }
  if(!key||!access)return send(response,503,{error:'Automatic analysis hasn’t been configured. Use Analyze with ChatGPT or add assets manually.'});
  if(!authorized(access,request.headers['x-reference-access'])){
    return send(response,403,{error:'Enter the project analysis access code in Analysis options.'});
  }
  let body=request.body;
  if(typeof body==='string'){
    try{body=JSON.parse(body);}
    catch{return send(response,400,{error:'Send a valid reference request.'});}
  }
  const {brief,frames}=body??{};
  const invalidFrame=frame=>typeof frame?.label!=='string'||frame.label.length>80||
    typeof frame.image!=='string'||frame.image.length>400000||
    !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(frame.image);
  if(typeof brief!=='string'||brief.length>3000||!Array.isArray(frames)||frames.length>8||frames.some(invalidFrame)||(!brief.trim()&&!frames.length)){
    return send(response,400,{error:'Add a description or up to eight reference frames.'});
  }
  const content=[{type:'input_text',text:'Scene description: '+(brief.trim()||'(use the source frames)')}];
  for(const frame of frames){
    content.push({type:'input_text',text:frame.label},{type:'input_image',image_url:frame.image,detail:'auto'});
  }
  try{
    const model=process.env.STORYBOARD_REFERENCE_MODEL||'gpt-4.1-mini';
    const upstream=await fetch('https://api.openai.com/v1/responses',{
      method:'POST',signal:AbortSignal.timeout(45000),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({model,store:false,instructions:layoutRules,input:[{role:'user',content}],
        text:{format:{type:'json_object'}},max_output_tokens:5500})
    });
    if(!upstream.ok)return send(response,502,{error:'The analysis service could not complete this request.'});
    const data=await upstream.json();
    const answer=data.output?.flatMap(item=>item.content??[])
      .filter(part=>part.type==='output_text').map(part=>part.text).join('');
    if(!answer)return send(response,422,{error:'The analysis service returned no usable layout.'});
    const result=JSON.parse(answer);
    if(!Array.isArray(result.assets)||!result.assets.length||result.assets.length>24){
      return send(response,422,{error:'The analysis did not identify an editable layout. Try a shorter clip or add context.'});
    }
    return send(response,200,{assets:result.assets});
  }catch{
    return send(response,502,{error:'The analysis service could not complete this request.'});
  }
}
