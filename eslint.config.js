// ESLint flat config（ESLint 9 以後只讀這個檔；原本的 .eslintrc.json、.eslintignore 已移到這裡）
const globals = require('globals');

module.exports = [
    // 原 .eslintignore
    { ignores: ['scripts/vendor/**', 'scripts/devtools-snippets/**', 'bookmarklets/**', 'node_modules/**'] },
    {
        files: ['**/*.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'script',
            globals: {
                ...globals.browser,
                ...globals.greasemonkey,
                GM_openInTab: 'readonly',
                GM_setValue: 'readonly',
                GM_getValue: 'readonly',
                GM_addValueChangeListener: 'readonly',
                GM_removeValueChangeListener: 'readonly',
                GM_xmlhttpRequest: 'readonly',
                GM_log: 'readonly',
                GM_info: 'readonly',
                GM_notification: 'readonly',
                GM_setClipboard: 'readonly',
                GM_getResourceText: 'readonly',
                GM_getResourceURL: 'readonly',
                GM_registerMenuCommand: 'readonly',
                GM_unregisterMenuCommand: 'readonly',
                unsafeWindow: 'readonly',
                pdfjsLib: 'readonly',
                OnClientClick_GetSelectedLabData: 'readonly',
                __doPostBack: 'readonly',
            },
        },
        rules: {
            'no-unused-vars': 'warn',
            'no-undef': 'error',
            'no-console': 'off',
            semi: ['warn', 'always'],
            eqeqeq: ['warn', 'always'],
            'no-eval': 'error',
            'no-implied-eval': 'error',
        },
    },
    // 建置工具與這個設定檔本身在 Node 跑
    {
        files: ['tools/**/*.js', 'eslint.config.js'],
        languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } },
    },
];
