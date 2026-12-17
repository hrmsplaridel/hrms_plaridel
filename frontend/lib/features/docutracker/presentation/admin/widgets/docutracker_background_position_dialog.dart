import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:printing/printing.dart';

typedef BackgroundPlacement = ({String mode, double scale, double x, double y});

const defaultBackgroundPlacement = (mode: 'fit', scale: 1.0, x: 0.0, y: 0.0);

BackgroundPlacement backgroundPlacementFromJson(Object? raw) {
  if (raw is! Map) return defaultBackgroundPlacement;
  return (
    mode: raw['mode'] as String? ?? 'fit',
    scale: (raw['scale'] as num?)?.toDouble() ?? 1,
    x: (raw['offset_x'] as num?)?.toDouble() ?? 0,
    y: (raw['offset_y'] as num?)?.toDouble() ?? 0,
  );
}

Map<String, Object> backgroundPlacementJson(BackgroundPlacement placement) => {
  'mode': placement.mode,
  'scale': placement.scale,
  'offset_x': placement.x,
  'offset_y': placement.y,
};

class DocuTrackerBackgroundPositionDialog extends StatefulWidget {
  const DocuTrackerBackgroundPositionDialog({
    super.key,
    required this.initial,
    required this.render,
  });

  final BackgroundPlacement initial;
  final Future<Uint8List> Function(BackgroundPlacement) render;

  @override
  State<DocuTrackerBackgroundPositionDialog> createState() =>
      _DocuTrackerBackgroundPositionDialogState();
}

class _DocuTrackerBackgroundPositionDialogState
    extends State<DocuTrackerBackgroundPositionDialog> {
  late BackgroundPlacement _placement = widget.initial;
  late Future<Uint8List> _preview = widget.render(_placement);

  void _update({String? mode, double? scale, double? x, double? y}) {
    setState(
      () => _placement = (
        mode: mode ?? _placement.mode,
        scale: scale ?? _placement.scale,
        x: x ?? _placement.x,
        y: y ?? _placement.y,
      ),
    );
  }

  void _refresh() => setState(() => _preview = widget.render(_placement));

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Position background'),
    scrollable: true,
    content: SizedBox(
      width: 420,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          DropdownButtonFormField<String>(
            initialValue: _placement.mode,
            key: ValueKey(_placement.mode),
            decoration: const InputDecoration(labelText: 'Fit mode'),
            items: const [
              DropdownMenuItem(value: 'fit', child: Text('Fit proportionally')),
              DropdownMenuItem(value: 'cover', child: Text('Cover page')),
              DropdownMenuItem(
                value: 'stretch',
                child: Text('Stretch to page'),
              ),
            ],
            onChanged: (value) {
              _update(mode: value);
              _refresh();
            },
          ),
          _slider('Scale', _placement.scale, .25, 4, (v) => _update(scale: v)),
          _slider(
            'Horizontal offset',
            _placement.x,
            -1,
            1,
            (v) => _update(x: v),
          ),
          _slider('Vertical offset', _placement.y, -1, 1, (v) => _update(y: v)),
          SizedBox(
            height: 240,
            child: FutureBuilder<Uint8List>(
              future: _preview,
              builder: (context, snapshot) {
                if (snapshot.connectionState != ConnectionState.done) {
                  return const Center(child: CircularProgressIndicator());
                }
                final bytes = snapshot.data;
                if (bytes == null) {
                  return const Center(
                    child: Text('Background preview unavailable.'),
                  );
                }
                return PdfPreview(
                  key: ObjectKey(bytes),
                  build: (_) async => bytes,
                  canChangePageFormat: false,
                  canChangeOrientation: false,
                  allowPrinting: false,
                  allowSharing: false,
                  canDebug: false,
                );
              },
            ),
          ),
        ],
      ),
    ),
    actions: [
      TextButton(
        onPressed: () {
          _update(mode: 'fit', scale: 1, x: 0, y: 0);
          _refresh();
        },
        child: const Text('Reset'),
      ),
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('Cancel'),
      ),
      FilledButton(
        onPressed: () => Navigator.pop(context, _placement),
        child: const Text('Apply'),
      ),
    ],
  );

  Widget _slider(
    String label,
    double value,
    double min,
    double max,
    ValueChanged<double> change,
  ) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text('$label ${(value * 100).round()}%'),
      Slider(
        value: value,
        min: min,
        max: max,
        divisions: (100 * (max - min)).round(),
        onChanged: change,
        onChangeEnd: (_) => _refresh(),
        semanticFormatterCallback: (value) =>
            '$label ${(value * 100).round()}%',
      ),
    ],
  );
}
