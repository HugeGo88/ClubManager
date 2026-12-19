export default [
  {
    files: ['scripts/electron*smoke.cjs'],
    rules: {
      'no-unused-vars': 'error'
    }
  },
  {
    files: ['src/renderer/*.js'],
    rules: {
      'no-restricted-globals': ['error',
        { name: 'alert', message: 'Use a localized in-app dialog instead.' },
        { name: 'confirm', message: 'Use the localized confirmation dialog instead.' },
        { name: 'prompt', message: 'Use a localized in-app dialog instead.' }
      ],
      'no-restricted-properties': ['error',
        { object: 'window', property: 'alert', message: 'Use a localized in-app dialog instead.' },
        { object: 'window', property: 'confirm', message: 'Use the localized confirmation dialog instead.' },
        { object: 'window', property: 'prompt', message: 'Use a localized in-app dialog instead.' },
        { object: 'window', property: 'onbeforeunload', message: 'Use the localized close confirmation instead.' },
        { object: 'globalThis', property: 'alert', message: 'Use a localized in-app dialog instead.' },
        { object: 'globalThis', property: 'confirm', message: 'Use the localized confirmation dialog instead.' },
        { object: 'globalThis', property: 'prompt', message: 'Use a localized in-app dialog instead.' },
        { object: 'globalThis', property: 'onbeforeunload', message: 'Use the localized close confirmation instead.' }
      ],
      'no-restricted-syntax': ['error',
        {
          selector: "CallExpression[callee.property.name='addEventListener'][arguments.0.value='beforeunload']",
          message: 'Use the localized close confirmation instead of a browser-generated prompt.'
        }
      ]
    }
  }
];
