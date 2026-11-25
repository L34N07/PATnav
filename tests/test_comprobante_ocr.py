import unittest
from datetime import date

from comprobante_ocr import merge_ocr_attempts, parse_mercado_pago_text


class MercadoPagoParserTests(unittest.TestCase):
    def test_extracts_current_receipt_fields(self):
        result = parse_mercado_pago_text(
            """
            Comprobante de transferencia
            Juan Perez
            CVU: 0000003100012345678901
            Importe $ 12.345,67
            Creada el 7 de mayo de 2026 - 14:35
            """,
            today=date(2026, 6, 2),
        )

        fields = result["fields"]
        self.assertEqual(fields["payer_name"]["value"], "Juan Perez")
        self.assertEqual(fields["account"]["type"], "CVU")
        self.assertEqual(fields["account"]["value"], "0000003100012345678901")
        self.assertEqual(fields["account"]["validation"], "valid")
        self.assertEqual(fields["amount"]["value"], "12345.67")
        self.assertEqual(fields["amount"]["display"], "$ 12.345,67")
        self.assertEqual(fields["payment_date"]["value"], "2026-05-07")
        self.assertEqual(fields["payment_date"]["datetime"], "2026-05-07T14:35")
        self.assertEqual(fields["payment_date"]["display"], "07/05/2026 - 14:35")
        self.assertEqual(result["missing_fields"], [])

    def test_supports_patnav_displayed_date_layout(self):
        result = parse_mercado_pago_text(
            """
            $ 10.000
            Maria Gomez
            Transferencia recibida
            3 / jun - 09:10 hs
            CBU 2850590940090418135201
            """,
            today=date(2026, 6, 2),
        )

        fields = result["fields"]
        self.assertEqual(fields["payer_name"]["value"], "Maria Gomez")
        self.assertEqual(fields["payment_date"]["value"], "2026-06-03")
        self.assertTrue(fields["payment_date"]["year_inferred"])
        self.assertIn(
            "DATE_YEAR_INFERRED",
            {warning["code"] for warning in result["warnings"]},
        )

    def test_prefers_holder_line_with_number_over_origin_bank(self):
        result = parse_mercado_pago_text(
            """
            $ 36.000 Vv Detalle
            Consorcio Propiet Del Edif Laprida 691
            Transferencia recibida
            27/jul - 12:31
            @ Aprobado
            Origen y destino
            A BBVA
            CBU: 0170475820000000137296 * CUIT: 30715655957
            B Coelsa
            < Mercado Pago >
            vos | Dinero disponible
            """,
            today=date(2026, 7, 29),
        )

        fields = result["fields"]
        self.assertEqual(
            fields["payer_name"]["value"],
            "Consorcio Propiet Del Edif Laprida 691",
        )
        self.assertEqual(fields["account"]["type"], "CBU")
        self.assertEqual(fields["account"]["value"], "0170475820000000137296")
        self.assertEqual(fields["amount"]["value"], "36000.00")
        self.assertEqual(fields["payment_date"]["value"], "2026-07-27")

    def test_uses_previous_year_across_year_boundary(self):
        result = parse_mercado_pago_text(
            "Creada el 28 de diciembre - 09:10",
            today=date(2026, 1, 3),
        )

        self.assertEqual(result["fields"]["payment_date"]["value"], "2025-12-28")

    def test_recovers_displayed_date_with_ocr_day_joined_to_month(self):
        result = parse_mercado_pago_text(
            """
            Transferencia recibida
            1/agel - 10:07
            """,
            today=date(2026, 9, 4),
        )

        fields = result["fields"]
        self.assertEqual(fields["payment_date"]["value"], "2026-08-11")
        self.assertEqual(fields["payment_date"]["display"], "11/08/2026 - 10:07")

    def test_accepts_displayed_date_when_ocr_loses_the_time_separator(self):
        result = parse_mercado_pago_text(
            """
            $36.000
            Reynaga Angela Argentina
            Transferencia recibida
            7/oct - 141
            CBU: 4530000800019486296081
            """,
            today=date(2026, 10, 12),
        )

        fields = result["fields"]
        self.assertEqual(fields["payment_date"]["value"], "2026-10-07")
        self.assertIsNone(fields["payment_date"]["datetime"])
        self.assertEqual(fields["payment_date"]["display"], "07/10/2026")
        self.assertEqual(fields["account"]["value"], "4530000800019486296081")

    def test_recovers_superscript_cents_joined_by_ocr(self):
        result = parse_mercado_pago_text(
            "Transferencia recibida\n$762.44116",
            today=date(2026, 10, 12),
        )

        amount = result["fields"]["amount"]
        self.assertEqual(amount["value"], "762441.16")
        self.assertEqual(amount["display"], "$ 762.441,16")
        self.assertTrue(amount["explicit_cents"])

    def test_accepts_common_ocr_misreads(self):
        result = parse_mercado_pago_text(
            "CVU: OOOOOO31OOO123456789O1\nImporte § 1.250,50",
            today=date(2026, 6, 2),
        )

        self.assertEqual(result["fields"]["account"]["value"], "0000003100012345678901")
        self.assertEqual(result["fields"]["amount"]["value"], "1250.50")

    def test_reports_missing_fields_for_unclear_text(self):
        result = parse_mercado_pago_text(
            "Comprobante borroso sin datos utiles",
            today=date(2026, 6, 2),
        )

        self.assertEqual(
            set(result["missing_fields"]),
            {"payer_name", "account", "amount", "payment_date"},
        )

    def test_merges_strongest_fields_from_multiple_ocr_passes(self):
        result = merge_ocr_attempts(
            [
                {
                    "name": "full",
                    "text": "Ana Lopez\nCVU 0000003100012345678901\nImporte $ 2.500,00",
                    "lines": [],
                },
                {
                    "name": "date_crop",
                    "text": "Creada el 4 de julio de 2026 - 11:20",
                    "lines": [],
                },
            ],
            today=date(2026, 7, 5),
        )

        self.assertEqual(result["missing_fields"], [])
        self.assertEqual(result["fields"]["account"]["source_attempt"], "full")
        self.assertEqual(result["fields"]["payment_date"]["source_attempt"], "date_crop")

    def test_amount_consensus_does_not_drop_thousands(self):
        result = merge_ocr_attempts(
            [
                {"name": "full_scaled_layout", "text": "$ 36.000", "lines": []},
                {"name": "full_default", "text": "$36.000", "lines": []},
                {"name": "full_scaled_sparse", "text": "$ 36.000", "lines": []},
                {"name": "amount_compact", "text": "$3.6", "lines": []},
            ],
            today=date(2026, 11, 13),
        )

        self.assertEqual(result["fields"]["amount"]["value"], "36000.00")

    def test_payer_consensus_beats_single_higher_confidence_crop(self):
        result = merge_ocr_attempts(
            [
                {"name": "full_scaled_layout", "text": "LnetS.A\nTransferencia recibida", "lines": []},
                {"name": "full_default", "text": "LnetS.A\nTransferencia recibida", "lines": []},
                {"name": "full_scaled_sparse", "text": "Lnet S.A\nTransferencia recibida", "lines": []},
                {
                    "name": "account_scaled",
                    "text": "Lhet S.A\nTransferencia recibida",
                    "lines": [
                        {"index": 0, "text": "Lhet S.A", "confidence": 0.95},
                        {"index": 1, "text": "Transferencia recibida", "confidence": 0.95},
                    ],
                },
            ],
            today=date(2026, 11, 21),
        )

        self.assertEqual(
            result["fields"]["payer_name"]["value"].replace(" ", ""),
            "LnetS.A",
        )

    def test_recovers_superscript_cents_from_previous_ocr_line(self):
        result = merge_ocr_attempts(
            [
                {
                    "name": "full_scaled_layout",
                    "text": "66\n$ 326.020° Detalle",
                    "lines": [
                        {"index": 0, "text": "66", "confidence": 0.91},
                        {"index": 1, "text": "$ 326.020° Detalle", "confidence": 0.28},
                    ],
                },
                {"name": "full_default", "text": "$326.020", "lines": []},
                {"name": "full_scaled_sparse", "text": "$ 326.020°°", "lines": []},
                {"name": "amount_compact", "text": "$326.02008", "lines": []},
            ],
            today=date(2026, 11, 13),
        )

        self.assertEqual(result["fields"]["amount"]["value"], "326020.66")

    def test_recovers_superscript_cents_across_dropdown_marker(self):
        result = merge_ocr_attempts(
            [
                {
                    "name": "full_scaled_layout",
                    "text": "82\nv\n$1.147.961\nHotel Carlos V S.R.L.",
                    "lines": [
                        {"index": 0, "text": "82", "confidence": 0.92},
                        {"index": 1, "text": "v", "confidence": 0.70},
                        {"index": 2, "text": "$1.147.961", "confidence": 0.88},
                    ],
                },
                {"name": "full_default", "text": "$1.147.961", "lines": []},
                {"name": "full_scaled_sparse", "text": "$1.147.961", "lines": []},
            ],
            today=date(2026, 11, 20),
        )

        self.assertEqual(result["fields"]["amount"]["value"], "1147961.82")

    def test_date_consensus_recovers_fused_double_one(self):
        result = merge_ocr_attempts(
            [
                {"name": "full_scaled_layout", "text": "1/nov - 13:25", "lines": []},
                {"name": "full_scaled_sparse", "text": "1/nov - 13:25", "lines": []},
                {"name": "date_scaled", "text": "T/nov - 13:25", "lines": []},
                {"name": "date_masked", "text": "M/nov - 13:25", "lines": []},
                {"name": "account_scaled", "text": "1/nov - 13:25", "lines": []},
            ],
            today=date(2026, 11, 13),
        )

        self.assertEqual(result["fields"]["payment_date"]["value"], "2026-11-11")
        self.assertEqual(result["fields"]["payment_date"]["datetime"], "2026-11-11T13:25")


if __name__ == "__main__":
    unittest.main()
