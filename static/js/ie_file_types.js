// File associations feed the tree, directory list, editor tabs and language mode.
(() => {
  const records = [
    ["python","Python","python","py pyw pyi pyx"], ["markdown","Markdown","markdown","md mdx markdown mdown mkd qmd"],
    ["json","JSON","json","json jsonl ndjson ipynb geojson"], ["json","JSONC","jsonc","jsonc"],
    ["bash","Shell","shellscript","sh bash zsh ksh bashrc zshrc bash_profile profile envrc slurm sbatch"],
    ["powershell","PowerShell","powershell","ps1 psd1 psm1"], ["ini","TOML","","toml"],
    ["ini","INI","properties","ini cfg conf properties env"], ["yaml","YAML","yaml","yaml yml"],
    ["javascript","JavaScript","javascript","js mjs cjs"], ["javascript","JSX","javascriptreact","jsx"],
    ["typescript","TypeScript","typescript","ts mts cts"], ["typescript","TSX","typescriptreact","tsx"],
    ["xml","HTML","html","html htm xhtml"], ["xml","XML","xml","xml xsd svg"], ["css","CSS","css","css"], ["scss","SCSS","scss","scss"], ["less","Less","less","less"],
    ["cpp","C++","cpp","cpp cc cxx hpp hh hxx"], ["c","C","c","c h"], ["cpp","CUDA","cuda-cpp","cu cuh"],
    ["csharp","C#","csharp","cs"], ["go","Go","go","go"], ["rust","Rust","rust","rs"], ["java","Java","java","java"],
    ["kotlin","Kotlin","kotlin","kt kts"], ["swift","Swift","swift","swift"], ["ruby","Ruby","ruby","rb"],
    ["r","R","r","r"], ["markdown","R Markdown","markdown","rmd"], ["latex","LaTeX","latex","tex ltx sty cls"],
    ["matlab","MATLAB","","m"], ["julia","Julia","julia","jl"], ["sql","SQL","sql","sql"],
    ["diff","Diff","","patch diff"], ["lua","Lua","lua","lua"], ["perl","Perl","perl","pl pm"],
    ["groovy","Groovy","groovy","groovy gradle"], ["cmake","CMake","","cmake"], ["makefile","Makefile","makefile","mk"],
    ["dockerfile","Dockerfile","dockerfile","dockerfile"], ["php","PHP","php","php"], ["graphql","GraphQL","","graphql gql"],
  ];
  const plain = {grammar:"", label:"纯文本", iconLanguage:""};
  const byExtension = new Map();
  for (const [grammar,label,iconLanguage,extensions] of records) {
    for (const ext of extensions.split(" ")) byExtension.set(ext,{grammar,label,iconLanguage});
  }
  const byName = new Map(Object.entries({
    dockerfile:"dockerfile", containerfile:"dockerfile", makefile:"mk", gnumakefile:"mk",
    "cmakelists.txt":"cmake", jenkinsfile:"groovy", gemfile:"rb", rakefile:"rb",
    ".gitconfig":"ini", ".editorconfig":"ini", ".npmrc":"ini", ".env":"env",
    ".gitignore":"ignore", ".dockerignore":"ignore", ".npmignore":"ignore", ".gitattributes":"ignore",
    "package-lock.json":"json", pipfile:"toml", "poetry.lock":"toml", "cargo.lock":"toml",
    "compose.yml":"yml", "compose.yaml":"yaml",
  }));
  function language(name, firstLine = "") {
    const key = String(name).split("/").pop().toLowerCase();
    const ext = byName.get(key) || (key.startsWith(".env.") ? "env" : /^(dockerfile|containerfile)\./.test(key) ? "dockerfile" : key.split(".").pop());
    if (ext === "ignore") return {...plain, label:"Git 配置", iconLanguage:"ignore"};
    const type = byExtension.get(ext);
    if (type) return type;
    if (firstLine.startsWith("#!")) {
      const interpreter = firstLine.slice(0,200).match(/\b(python[\d.]*|(?:ba|z|k)?sh|node|ruby|perl|pwsh)(?:\s|$)/)?.[1];
      if (interpreter) return byExtension.get(interpreter.startsWith("python") ? "py" : ({node:"js",ruby:"rb",perl:"pl",pwsh:"ps1"})[interpreter] || "sh");
    }
    return plain;
  }
  function glyph(name, kind = "file") {
    if (kind !== "file") return icon(({directory:"folder",link:"link"})[kind] || "file");
    const theme = window.daybookSeti;
    if (!theme) return icon("file");
    const key = String(name).split("/").pop().toLowerCase();
    // Named files take precedence, including README and LICENSE with a text extension.
    let id = Object.hasOwn(theme.names,key) ? theme.names[key] : null;
    if (!id && /^(licen[cs]e|copying)([.-]|$)/.test(key)) id = theme.names.license;
    if (!id && /^readme([.-]|$)/.test(key)) id = theme.names.readme;
    const suffixes = key.split(".");
    for (let i = 1; !id && i < suffixes.length; i++) {
      const suffix = suffixes.slice(i).join(".");
      if (Object.hasOwn(theme.extensions,suffix)) id = theme.extensions[suffix];
    }
    const lang = language(key);
    if (!id && lang.iconLanguage) id = theme.languages[lang.iconLanguage];
    const [code, color] = theme.glyphs[id || theme.file];
    return `<span class="rf-type-icon" aria-hidden="true" data-file-icon="${id || theme.file}" style="--type-color:${color}">${String.fromCodePoint(code)}</span>`;
  }
  window.daybookFileTypes = {language,glyph};
})();
