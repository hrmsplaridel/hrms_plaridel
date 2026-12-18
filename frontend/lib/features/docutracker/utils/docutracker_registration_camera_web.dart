import 'dart:async';
import 'dart:js_interop';

import 'package:web/web.dart' as web;

const supportsRegistrationCamera = true;

Future<List<int>?> captureRegistrationPhoto() async {
  final result = Completer<web.File?>();
  final input = web.HTMLInputElement()
    ..type = 'file'
    ..accept = 'image/jpeg,image/png'
    ..setAttribute('capture', 'environment');
  input.style.display = 'none';
  final onChange = ((web.Event _) => result.complete(
    input.files?.item(0),
  )).toJS;
  final onCancel = ((web.Event _) => result.complete(null)).toJS;
  input.addEventListener('change', onChange);
  input.addEventListener('cancel', onCancel);
  web.document.body?.appendChild(input);
  try {
    input.click();
    final file = await result.future.timeout(
      const Duration(minutes: 2),
      onTimeout: () => null,
    );
    if (file == null) return null;
    if (file.size > 10 * 1024 * 1024) {
      throw StateError('The photo exceeds 10 MB.');
    }
    return (await file.arrayBuffer().toDart).toDart.asUint8List();
  } finally {
    input.removeEventListener('change', onChange);
    input.removeEventListener('cancel', onCancel);
    input.remove();
  }
}
