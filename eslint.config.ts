import antfu from "@antfu/eslint-config"

export default antfu(
  {
    typescript: true,
    react: true,
    markdown: false,
    stylistic: {
      quotes: "double",
    },
    formatters: true,
  },
  {
    rules: {
      "react/naming-convention-context-name": "off",
    },
  },
  {
    files: ["**/*.cjs", "public/**/*.js", "server.cjs"],
    rules: {
      "no-use-before-define": [
        "error",
        { functions: false, classes: false, variables: false },
      ],
      "node/prefer-global/buffer": "off",
      "node/prefer-global/process": "off",
      "no-control-regex": "off",
      "regexp/no-super-linear-backtracking": "warn",
      "regexp/no-contradiction-with-assertion": "warn",
      "regexp/optimal-lookaround-quantifier": "warn",
    },
  },
  {
    files: ["test/**"],
    rules: {
      "accessor-pairs": "off",
      "unicorn/no-new-array": "off",
    },
  },
  {
    files: ["test/fixtures/**"],
    rules: {
      "unicorn/prefer-dom-node-text-content": "off",
    },
  },
  {
    files: ["**/*.md"],
    rules: {
      "no-irregular-whitespace": "off",
    },
  },
  {
    files: ["server.cjs", "electron/launch.cjs"],
    rules: {
      "no-console": "off",
    },
  },
  {
    files: ["migration/assets/*.cjs"],
    rules: {
      "no-console": "off",
    },
  },
)
