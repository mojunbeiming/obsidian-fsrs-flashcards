# Vendored DSH UI CSS

Source: https://github.com/deepseek-ai/deepseek-harness (master)
Observed version: @deepseek-ai/dsh-client-ui-conversation 0.2.2-rc.1

- InputBar.module.css
- ModelSelect.module.css
- PermissionSelect.module.css

MIT License, Copyright (c) 2026 DeepSeek. The declarations are copied from upstream.
tools/build-dsh-ui-css.mjs only prefixes class names and appends the generated
block to styles.css; it does not change dimensions, colors or selectors otherwise.
