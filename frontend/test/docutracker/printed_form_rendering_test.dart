import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_purchase_items.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_table.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/widgets/docutracker_background_position_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_designed_print.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_print_layout.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('background position settings round trip in page units', () {
    const placement = (mode: 'cover', scale: 1.4, x: -.3, y: .15);
    expect(
      backgroundPlacementFromJson(backgroundPlacementJson(placement)),
      placement,
    );
    expect(backgroundPlacementFromJson(null), defaultBackgroundPlacement);
  });

  test(
    'custom Memo and Purchase Request continuations preserve multi-page tables',
    () async {
      final text = List.filled(
        18,
        'Synthetic paragraph for María de los Ángeles.',
      ).join(' ');
      final memo = DocumentTable(
        cells: [
          for (var row = 1; row <= 12; row++)
            ['Memo row $row', List.filled(11, 'line $row').join('\n')],
        ],
      );
      final purchase = DocumentPurchaseItems(
        rows: [
          for (var row = 1; row <= 43; row++)
            ['$row', 'box', 'Synthetic purchase item $row', '2', '₱10', '₱20'],
        ],
        total: '₱860',
      );
      for (final (type, orientation, operations) in [
        (
          'memo',
          'portrait',
          [
            {
              'insert': '$text\n',
              'attributes': {'bold': true},
            },
            {'insert': memo.toInsertJson()},
            {'insert': 'End of the Memorandum body.\n'},
          ],
        ),
        (
          'purchaseRequest',
          'landscape',
          [
            {'insert': purchase.toInsertJson()},
            {'insert': 'End of the Purchase Request items.\n'},
          ],
        ),
      ]) {
        final bytes = await buildDocuTrackerFormattedContinuation(
          layout: docuTrackerPrintLayoutDefaults(
            documentType: type,
            orientation: orientation,
          ),
          title: 'Synthetic $type',
          pages: [DocuTrackerDocumentPage(delta: operations)],
        );
        expect(bytes, isNotNull);
        final pageCount = RegExp(
          r'/Type\s*/Page\b',
        ).allMatches(latin1.decode(bytes!)).length;
        expect(pageCount, inInclusiveRange(2, 8), reason: type);
        final folder = Platform.environment['DOCUTRACKER_RENDER_FIXTURE_DIR'];
        if (folder != null) {
          await File('$folder/printed-form-$type.pdf').writeAsBytes(bytes);
        }
      }
    },
  );
}
