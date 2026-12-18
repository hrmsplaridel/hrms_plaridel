import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

Future<String?> scanDocuTrackerTrackingCode(BuildContext context) {
  return showDialog<String>(
    context: context,
    builder: (_) => const _TrackingScanner(),
  );
}

class _TrackingScanner extends StatefulWidget {
  const _TrackingScanner();

  @override
  State<_TrackingScanner> createState() => _TrackingScannerState();
}

class _TrackingScannerState extends State<_TrackingScanner> {
  final _reference = TextEditingController();
  bool _finished = false;
  bool _camera = kIsWeb || defaultTargetPlatform == TargetPlatform.android;

  @override
  void dispose() {
    _reference.dispose();
    super.dispose();
  }

  void _finish(String value) {
    if (_finished || value.trim().isEmpty) return;
    _finished = true;
    Navigator.of(context).pop(value.trim());
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Scan document QR'),
      scrollable: true,
      content: SizedBox(
        width: 330,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (_camera)
              SizedBox(
                height: 220,
                child: MobileScanner(
                  errorBuilder: (_, error) => Center(
                    child: Text(
                      error.errorCode == MobileScannerErrorCode.permissionDenied
                          ? 'Camera permission was denied. Enter the tracking reference below.'
                          : 'Camera unavailable. Enter the tracking reference below.',
                    ),
                  ),
                  onDetect: (capture) {
                    for (final barcode in capture.barcodes) {
                      final value = barcode.rawValue;
                      if (barcode.format == BarcodeFormat.qrCode &&
                          value != null) {
                        _finish(value);
                        return;
                      }
                    }
                  },
                ),
              ),
            if (!_camera)
              const Text('Enter the reference printed under the QR code.'),
            TextField(
              controller: _reference,
              decoration: const InputDecoration(
                labelText: 'Tracking reference',
              ),
              textInputAction: TextInputAction.search,
              onTap: () {
                if (_camera) setState(() => _camera = false);
              },
              onSubmitted: _finish,
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: () => _finish(_reference.text),
          child: const Text('Find document'),
        ),
      ],
    );
  }
}
