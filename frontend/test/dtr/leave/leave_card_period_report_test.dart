import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/dtr/leave/models/leave_balance_ledger.dart';
import 'package:hrms_plaridel/features/dtr/leave/models/leave_request.dart';
import 'package:hrms_plaridel/features/dtr/leave/models/leave_type.dart';
import 'package:hrms_plaridel/features/dtr/leave/utils/leave_card_period_report.dart';

LeaveBalanceLedgerEntry movement(
  String id,
  String bucket,
  double days,
  String date, {
  String type = 'vacationLeave',
  String action = 'adjustment',
  Map<String, dynamic>? meta,
  String? request,
}) => LeaveBalanceLedgerEntry(
  id: id,
  userId: 'employee',
  leaveType: type,
  action: action,
  affectedBucket: bucket,
  daysChanged: days,
  actorKind: 'system',
  createdAt: DateTime.parse(date),
  metadataJson: meta,
  relatedLeaveRequestId: request,
);

void main() {
  test(
    'older single-month ledger accrual is retained alongside newer postings',
    () {
      final report = LeaveCardPeriodReport.build(
        range: LeaveCardMonthRange(DateTime(2026, 8), DateTime(2026, 9)),
        vacationRemainingDays: 2.5,
        sickRemainingDays: 0,
        ledger: [
          movement(
            'legacy',
            'earned',
            1.25,
            '2026-09-01',
            action: 'monthly_accrual',
            meta: {'target_year_month': '2026-08'},
          ),
        ],
        accrualPostings: [
          LeaveAccrualPosting(
            leaveType: 'vacationLeave',
            serviceMonth: DateTime(2026, 9),
            creditedDays: 1.25,
          ),
        ],
      );
      expect(report.openingVacation, 0);
      expect(report.closingVacation, 2.5);
      expect(
        report.rows.where((r) => r.particulars == 'Monthly accrual'),
        hasLength(2),
      );
    },
  );
  test(
    'partially documented catch-up batch is refused instead of dropping credits',
    () {
      expect(
        () => LeaveCardPeriodReport.build(
          range: LeaveCardMonthRange(DateTime(2026, 7), DateTime(2026, 8)),
          vacationRemainingDays: 2.5,
          sickRemainingDays: 0,
          ledger: [
            movement(
              'batch',
              'earned',
              2.5,
              '2026-09-01',
              action: 'monthly_accrual',
              meta: {'target_year_month': '2026-08', 'months_credited': 2},
            ),
          ],
          accrualPostings: [
            LeaveAccrualPosting(
              leaveType: 'vacationLeave',
              serviceMonth: DateTime(2026, 8),
              creditedDays: 1.25,
            ),
          ],
        ),
        throwsStateError,
      );
    },
  );
  test(
    'fully reversed DTR deduction is omitted and ISO service dates are accepted',
    () {
      final report = LeaveCardPeriodReport.build(
        range: LeaveCardMonthRange(DateTime(2026, 9), DateTime(2026, 9)),
        vacationRemainingDays: 10,
        sickRemainingDays: 0,
        ledger: [
          movement(
            'original',
            'used',
            1,
            '2026-10-01',
            action: 'attendance_deduction',
            meta: {'service_month': '2026-09-01'},
          ),
          movement(
            'reversed',
            'used',
            -1,
            '2026-11-01',
            action: 'attendance_deduction_adjusted',
            meta: {'service_month': '2026-09-01'},
          ),
        ],
      );
      expect(report.openingVacation, 10);
      expect(report.closingVacation, 10);
      expect(report.activityCount, 0);
      expect(report.rows, hasLength(2));
    },
  );
  test(
    'month range normalizes dates, includes December and rejects reversed ranges',
    () {
      final range = LeaveCardMonthRange(
        DateTime(2026, 12, 15),
        DateTime(2027, 1, 20),
      );
      expect(range.from, DateTime(2026, 12));
      expect(range.endExclusive, DateTime(2027, 2));
      expect(range.label, 'Dec 2026 - Jan 2027');
      expect(
        () => LeaveCardMonthRange(DateTime(2026, 10), DateTime(2026, 9)),
        throwsArgumentError,
      );
    },
  );
  test(
    'opening and closing exclude future credits and deductions, ignoring pending reservations',
    () {
      final report = LeaveCardPeriodReport.build(
        range: LeaveCardMonthRange(DateTime(2026, 9), DateTime(2026, 9)),
        vacationRemainingDays: 11.5,
        sickRemainingDays: 8,
        ledger: [
          movement(
            'sep',
            'earned',
            1.25,
            '2026-10-01',
            action: 'monthly_accrual',
            meta: {'target_year_month': '2026-09'},
          ),
          movement('used', 'used', 2, '2026-09-15'),
          movement(
            'oct',
            'earned',
            1.25,
            '2026-11-01',
            action: 'monthly_accrual',
            meta: {'service_month': '2026-10'},
          ),
          movement('pending', 'pending', 3, '2026-09-10'),
          movement('sick', 'used', 2, '2026-10-10', type: 'sickLeave'),
        ],
      );
      expect(report.openingVacation, 11);
      expect(report.closingVacation, 10.25);
      expect(report.openingSick, 10);
      expect(report.closingSick, 10);
      expect(report.rows.first.particulars, 'Balance brought forward');
      expect(report.rows.last.particulars, 'Closing balance');
      expect(report.rows.where((r) => r.period == '2026-10'), isEmpty);
      expect(report.rows.any((r) => r.vacEarned == '1.250'), isTrue);
    },
  );
  test(
    'actual postings split catch-up accrual and preserve corrections in the service month',
    () {
      final report = LeaveCardPeriodReport.build(
        range: LeaveCardMonthRange(DateTime(2026, 8), DateTime(2026, 8)),
        vacationRemainingDays: 12.95,
        sickRemainingDays: 0,
        ledger: [
          movement(
            'batch',
            'earned',
            2.5,
            '2026-09-01',
            action: 'monthly_accrual',
            meta: {'months_credited': 2, 'target_year_month': '2026-08'},
          ),
          movement(
            'deduct',
            'used',
            1,
            '2026-09-01',
            action: 'attendance_deduction',
            meta: {'service_month': '2026-08'},
          ),
          movement(
            'reverse',
            'used',
            -0.2,
            '2026-11-01',
            action: 'attendance_deduction_adjusted',
            meta: {'service_month': '2026-08'},
          ),
        ],
        accrualPostings: [
          LeaveAccrualPosting(
            leaveType: 'vacationLeave',
            serviceMonth: DateTime(2026, 7),
            creditedDays: 1.25,
          ),
          LeaveAccrualPosting(
            leaveType: 'vacationLeave',
            serviceMonth: DateTime(2026, 8),
            creditedDays: 1.25,
          ),
        ],
      );
      expect(report.openingVacation, 12.5);
      expect(report.closingVacation, 12.95);
      expect(
        report.rows
            .where((r) => r.particulars.startsWith('DTR'))
            .single
            .vacWithPay,
        '0.8',
      );
      expect(
        report.rows
            .where((r) => r.particulars == 'Monthly accrual')
            .single
            .vacEarned,
        '1.250',
      );
    },
  );
  test(
    'leave requests appear once with no invented accrual and separate paid/unpaid days',
    () {
      final request = LeaveRequest(
        id: 'req',
        userId: 'employee',
        leaveType: LeaveType.sickLeave,
        startDate: DateTime(2026, 9, 30),
        endDate: DateTime(2026, 10, 2),
        status: LeaveRequestStatus.approved,
        approvedDaysWithPay: 2,
        approvedDaysWithoutPay: 1,
      );
      final report = LeaveCardPeriodReport.build(
        range: LeaveCardMonthRange(DateTime(2026, 9), DateTime(2026, 9)),
        vacationRemainingDays: 0,
        sickRemainingDays: 8,
        requests: [request],
        ledger: [
          movement(
            'paid',
            'used',
            2,
            '2026-08-25',
            type: 'sickLeave',
            action: 'leave_approved',
            request: 'req',
          ),
          movement(
            'hold',
            'pending',
            -2,
            '2026-08-25',
            type: 'sickLeave',
            action: 'leave_approved',
            request: 'req',
          ),
        ],
      );
      final rows = report.rows
          .where((r) => r.particulars == 'Sick Leave')
          .toList();
      expect(rows, hasLength(1));
      expect(rows.single.slWithPay, '2');
      expect(rows.single.slWithoutPay, '1');
      expect(rows.single.slEarned, isEmpty);
      expect(report.openingSick, 10);
      expect(report.closingSick, 8);
    },
  );
  test(
    'empty month carries balances forward and ranges before verified opening are refused',
    () {
      final report = LeaveCardPeriodReport.build(
        range: LeaveCardMonthRange(DateTime(2026, 9), DateTime(2026, 9)),
        vacationRemainingDays: 15,
        sickRemainingDays: 7,
        ledger: [],
      );
      expect(report.activityCount, 0);
      expect(report.rows, hasLength(2));
      expect(report.closingVacation, 15);
      expect(
        () => LeaveCardPeriodReport.build(
          range: LeaveCardMonthRange(DateTime(2026, 7), DateTime(2026, 8)),
          vacationRemainingDays: 15,
          sickRemainingDays: 7,
          ledger: [
            movement(
              'opening',
              'adjusted',
              15,
              '2026-11-01',
              action: 'opening_balance',
              meta: {'cutoff_date': '2026-08-31'},
            ),
          ],
        ),
        throwsStateError,
      );
    },
  );
  test(
    'ambiguous legacy catch-up history cannot produce a guessed historical balance',
    () {
      expect(
        () => LeaveCardPeriodReport.build(
          range: LeaveCardMonthRange(DateTime(2026, 7), DateTime(2026, 7)),
          vacationRemainingDays: 2.5,
          sickRemainingDays: 0,
          ledger: [
            movement(
              'batch',
              'earned',
              2.5,
              '2026-09-01',
              action: 'monthly_accrual',
              meta: {'months_credited': 2, 'target_year_month': '2026-08'},
            ),
          ],
        ),
        throwsStateError,
      );
    },
  );

  group('paper leave card history', () {
    LeaveOpeningHistoryEntry line(
      int no,
      String type,
      String from,
      String to,
      String particulars, {
      double vlEarned = 0,
      double vlUsed = 0,
      double slEarned = 0,
      double slUsed = 0,
      double vlWithoutPay = 0,
    }) => LeaveOpeningHistoryEntry.fromJson({
      'line_no': no,
      'entry_type': type,
      'period_from': from,
      'period_to': to,
      'particulars': particulars,
      'vl_earned': vlEarned,
      'vl_used': vlUsed,
      'vl_without_pay': vlWithoutPay,
      'sl_earned': slEarned,
      'sl_used': '$slUsed',
      'sl_without_pay': 0,
    });
    final history = [
      line(
        1,
        'balance_forward',
        '2026-01-01',
        '2026-01-01',
        'Balance forward',
        vlEarned: 40.5,
        slEarned: 50,
      ),
      line(
        2,
        'entry',
        '2026-01-01',
        '2026-01-31',
        'Monthly earning',
        vlEarned: 1.25,
        slEarned: 1.25,
      ),
      line(3, 'entry', '2026-03-09', '2026-03-11', 'Vacation leave', vlUsed: 3),
      line(
        4,
        'entry',
        '2026-07-01',
        '2026-07-31',
        'Late/undertime July',
        vlUsed: 0.125,
        vlWithoutPay: 0.5,
      ),
    ];
    // Paper card closes at VL 38.625 / SL 51.25; the system had 0.667 VL
    // earned before the opening, which the opening adjustment superseded.
    final ledger = [
      movement('old', 'earned', 0.667, '2026-11-20'),
      movement(
        'ov',
        'adjusted',
        37.958,
        '2026-12-10',
        action: 'opening_balance',
        meta: {'cutoff_date': '2026-11-30'},
      ),
      movement(
        'os',
        'adjusted',
        51.25,
        '2026-12-10',
        type: 'sickLeave',
        action: 'opening_balance',
        meta: {'cutoff_date': '2026-11-30'},
      ),
    ];
    final postings = [
      for (final t in ['vacationLeave', 'sickLeave'])
        LeaveAccrualPosting(
          leaveType: t,
          serviceMonth: DateTime(2026, 12),
          creditedDays: 1.25,
        ),
    ];
    LeaveCardPeriodReport build(DateTime from, {bool withHistory = true}) =>
        LeaveCardPeriodReport.build(
          range: LeaveCardMonthRange(from, DateTime(2026, 12)),
          vacationRemainingDays: 39.875,
          sickRemainingDays: 52.5,
          ledger: ledger,
          accrualPostings: postings,
          openingHistory: withHistory ? history : const [],
        );

    test('runs the VL and SL balance from the paper card into system rows', () {
      final report = build(DateTime(2026, 1));
      expect(report.openingVacation, 40.5);
      expect(report.openingSick, 50);
      final byLabel = {for (final r in report.rows) r.particulars: r};
      final march = byLabel['Vacation leave · paper card']!;
      expect(march.vacWithPay, '3');
      expect(march.vacBalance, '38.75');
      expect(march.period, '03/09/2026 - 03/11/2026');
      final july = byLabel['Late/undertime July · paper card']!;
      expect(july.vacBalance, '38.625');
      expect(july.vacWithoutPay, '0.5');
      expect(byLabel['Monthly earning · paper card']!.slEarned, '1.250');
      expect(byLabel.containsKey('Verified opening balance'), isFalse);
      expect(report.rows.last.particulars, 'Closing balance');
      expect(report.closingVacation, 39.875);
      expect(report.closingSick, 52.5);
    });

    test(
      'catch-up accruals on or before the cutoff are replaced by history',
      () {
        final report = LeaveCardPeriodReport.build(
          range: LeaveCardMonthRange(DateTime(2026, 1), DateTime(2026, 12)),
          vacationRemainingDays: 39.875,
          sickRemainingDays: 52.5,
          ledger: [
            movement(
              'catchup',
              'earned',
              3.75,
              '2026-12-14',
              action: 'monthly_accrual',
              meta: {'months_credited': 3, 'target_year_month': '2026-11'},
            ),
            ...ledger,
          ],
          accrualPostings: postings,
          openingHistory: history,
        );
        expect(report.openingVacation, 40.5);
        expect(report.closingVacation, 39.875);
      },
    );

    test('a later From month brings the paper-card balance forward', () {
      expect(build(DateTime(2026, 2)).openingVacation, 41.75);
      expect(build(DateTime(2026, 12)).openingVacation, 38.625);
    });

    test('ranges before the paper card history are rejected', () {
      expect(
        () => build(DateTime(2025, 12)),
        throwsA(
          isA<StateError>().having(
            (e) => e.message,
            'message',
            contains('Paper leave card history starts'),
          ),
        ),
      );
    });

    test('history starts at the balance forward month, not January', () {
      LeaveCardPeriodReport midYear(DateTime from) =>
          LeaveCardPeriodReport.build(
            range: LeaveCardMonthRange(from, DateTime(2026, 12)),
            vacationRemainingDays: 11.25,
            sickRemainingDays: 11.25,
            ledger: const [],
            openingHistory: [
              line(
                1,
                'balance_forward',
                '2026-06-30',
                '2026-06-30',
                'Balance forward',
                vlEarned: 5,
                slEarned: 5,
              ),
              line(
                2,
                'entry',
                '2026-07-01',
                '2026-11-30',
                'Earnings',
                vlEarned: 6.25,
                slEarned: 6.25,
              ),
            ],
          );
      expect(
        () => midYear(DateTime(2026, 5)),
        throwsA(
          isA<StateError>().having(
            (e) => e.message,
            'message',
            contains('06/01/2026'),
          ),
        ),
      );
      expect(midYear(DateTime(2026, 6)).openingVacation, 5);
    });

    test('without history the opening cutoff still limits the range', () {
      expect(
        () => build(DateTime(2026, 1), withHistory: false),
        throwsA(isA<StateError>()),
      );
    });

    test('ledger response parses opening history', () {
      final result = LeaveLedgerResult.fromJson({
        'total': 0,
        'rows': const [],
        'opening_history': [
          {
            'line_no': 1,
            'entry_type': 'balance_forward',
            'period_from': '2026-01-01',
            'period_to': '2026-01-01',
            'particulars': 'Balance forward',
            'vl_earned': 40.5,
            'sl_earned': '50.000',
          },
        ],
      });
      expect(result.openingHistory.single.isBalanceForward, isTrue);
      expect(result.openingHistory.single.slEarned, 50);
      expect(result.openingHistory.single.vlUsed, 0);
    });
  });
}
