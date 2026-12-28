import {createExcerptSelector,inspectEdit,planEdits,type EditProject,type ExcerptOptions} from "@kitsra/kavio-render/editor";

// Obtain transcript permission before passing even a shortlist to a provider.
// Keep the full project, media paths and write access in the trusted host.
export async function previewExcerpts(
  snapshot: EditProject,
  phrases: string[],
  nominate: (choices: {choice: number; text: string}[]) => Promise<unknown>,
  readCurrent: () => Promise<EditProject>,
  options: ExcerptOptions = {}
) {
  const selector=createExcerptSelector(snapshot,inspectEdit(snapshot).revision,phrases,options);
  if (selector.choices.length<phrases.length) throw new Error("Try more specific transcript phrases.");
  const answer=await nominate(selector.choices);
  if (!Array.isArray(answer)) throw new Error("Expected an ordered list of excerpt IDs.");
  const current=await readCurrent();
  return selector.select(current,answer).map(({operations})=>{
    const request={baseRevision:selector.revision,operations};
    const {summary}=planEdits(current,request);
    return {request,summary};
  });
}
