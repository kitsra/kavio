import { brand } from "./fixtures.mjs";

const captions = { op:"set_captions", enabled:true };
const fix = { op:"correct_word", index:0, word:"Ridge" };
const trim = { op:"trim_scene", id:"Ridge", start:0.75, end:1.75 };
const lower = { op:"add_lower_third", id:"Ridge", frame:0, durationFrames:20, text:"Field notes" };
const style = { op:"set_brand", brand };
const ridge = [0,5,30], coast = [1,5,30], city = [2,5,30];
const original = [ridge,coast,city];

// Each reference segment specifies source index, local in frame and length.
// Keep these independent from the engine's planner and compiled timeline.
export const recipes = [
  ["Shorter opening","Remove half a second from the start of Ridge.","The orange opening lasts one second. Coast and City stay intact.",[trim],[[0,15,20],coast,city]],
  ["A follow-up title","Keep that shorter opening and add “Field notes” over it.","The nameplate enters on Ridge and disappears before the boat.",[lower],[[0,15,20],coast,city]],
  ["Night first","Start with City, then play Ridge and Coast.","Purple buildings open the sequence and the boat closes it.",[{op:"move_scene",id:"City",toIndex:0}],[city,ridge,coast]],
  ["Hold the coast","Repeat Coast once in place.","The sailboat shot restarts after 30 frames.",[{op:"duplicate_scene",id:"Coast"}],[ridge,coast,coast,city]],
  ["Skip the middle","Remove Coast entirely.","The mountain cuts straight to the skyline.",[{op:"remove_scene",id:"Coast"}],[ridge,city]],
  ["Split and return","Move the second half of Ridge to the very end.","The final 15 frames return to the mountain.",[{op:"split_scene",id:"Ridge",frame:15},{op:"move_scene",id:"scene-copy-1",toIndex:3}],[[0,5,15],coast,city,[0,20,15]]],
  ["Roll the cut","Move the first cut five frames later without changing total length.","Ridge gains five frames and Coast gives up its first five.",[{op:"roll_edit",id:"Ridge",deltaFrames:5}],[[0,5,35],[1,10,25],city]],
  ["Change the take","Slip Coast forward five frames inside the same slot.","The boat begins slightly closer and both cuts stay fixed.",[{op:"slip_scene",id:"Coast",deltaFrames:5}],[ridge,[1,10,30],city]],
  ["Slide the middle","Move Coast five frames earlier without changing its content.","Ridge is shorter, City is longer, and Coast retains all 30 frames.",[{op:"slide_scene",id:"Coast",deltaFrames:-5}],[[0,5,25],coast,[2,0,35]]],
  ["Cold open","Insert the first half second of City before Ridge.","Ten frames of purple precede the original edit.",[{op:"insert_source",sourceIndex:2,inFrame:0,atFrame:0,durationFrames:10}],[[2,0,10],...original]],
  ["Cover a cut","Cover the first join with ten frames of City.","A half-second skyline bridges orange and teal without extending the edit.",[{op:"overwrite_source",sourceIndex:2,inFrame:10,atFrame:25,durationFrames:10}],[[0,5,25],[2,10,10],[1,10,25],city]],
  ["Close a gap","Extract the middle half second of Coast.","The boat jumps ahead ten frames, then cuts to City.",[{op:"extract_range",atFrame:40,durationFrames:10}],[ridge,[1,5,10],[1,25,10],city]],
  ["Fix a name","Correct Ridg to Ridge and show all three location captions.","Watch the spelling and highlight on the first caption.",[fix,captions],original],
  ["Cut by transcript","Remove the interval tagged Coast everywhere.","Two short pieces of the boat remain, five frames on either side.",[{op:"remove_words",indexes:[1]}],[ridge,[1,5,5],[1,30,5],city]],
  ["Caption palette","Use pale gold highlights and larger location captions.","Ridge, Coast and City appear in gold while each word is active.",[fix,captions,style],original],
  ["Reusable nameplate","Add a branded “Field notes” lower third to Ridge.","A cream title on a dark panel slides in and clears before Coast.",[style,lower],original],
  ["Vertical trailer","Frame the three landscapes for a vertical screen.","The peak, boat and moon remain visible in the tall crop.","portrait",original],
  ["Find an excerpt","Use the transcript to isolate the exact Coast interval.","Only the boat plays for one second.","search",[[1,10,20]]],
  ["Provider handoff","Use a provider’s timing labels to keep the narrated boat shot centered.","The portrait view follows the supplied focus region while narration is active.","provider",original],
  ["Undo a revision","Remove Coast, then restore the original edit without erasing history.","The returned shot is back between the mountain and city.","history",original],
].map(([title,prompt,check,action,expected],i)=>({id:String(i+1).padStart(2,"0"),title,prompt,check,action,expected}));
