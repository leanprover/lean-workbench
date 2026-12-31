module

import Lean.Server.References
open Lean

/-!
usage: lean --run write-ilean-mmap.lean DIR

Traverses a directory and writes .ilean.mmap files for each .ilean file.

With the `LEAN_EXPERIMENTAL_CHECK_FOR_MEMORY_BACKED_ILEANS` environment variable set to `true`,
these files will be used as described in https://github.com/leanprover/lean4/pull/14421
-/

/-- As an argument to System.FilePath.walkDir, prevents following symlinks -/
def noSymlink (dir : System.FilePath) : IO Bool := do
  let metadata : IO.FS.Metadata ← dir.symlinkMetadata
  return metadata.type == .dir

public def main (args : List String) : IO Unit := do
  let .some dir := args.head?
    | throw (IO.userError "No argument provided")
  let dir : System.FilePath := ⟨dir⟩
  let mut files := 0
  let mut ileans := 0
  let mut converted := 0
  let mut errors := 0
  for file in ← dir.walkDir noSymlink do
    files := files + 1
    let mmapFile := file.withExtension Server.Ilean.compactedExt
    if file.extension == some "ilean" && (← file.symlinkMetadata).type == .file then
      ileans := ileans + 1
      if !(← mmapFile.pathExists) then
        try
          let ilean ← Server.Ilean.load file
          -- This is safe even if .ilean.mmap file exists and is in use: CompactedRegion.save writes to a temp file and renames
          let _ ← unsafe CompactedRegion.save mmapFile (ilean.module ++ `ilean.mmap) ilean #[] none
          converted := converted + 1
        catch e =>
          IO.eprintln s!"\x1b[1;31mError\x1b[0m \x1b[31mconverting ilean {file}\x1b[0m: {e}"
          errors := errors + 1

  println! s!"Inspected {files} files, converted {converted} of {ileans} .ilean files to \
    .ilean.mmap under {dir}"
  if errors > 0 then
    println!
      s!"\x1b[1;31mThere were {errors} error(s), some ilean files could not be converted.\x1b[0m "
