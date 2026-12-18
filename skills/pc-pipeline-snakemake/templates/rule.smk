# Illustrative rules showing six-plane isomorphism, Hive leaf partitioning,
# contract consumption, and explicit-CLI execution in the prepared environment.
# Size threads and resources for the workload and site limits.

RAW = config["raw_data_dir"]
PROCESSED = config["processed_dir"]
RESULTS = config["results_dir"]
LOGS = config["logs_dir"]


# Stage-private input helper (lives inside its own .smk; no common.smk).
def _raw_reads_path(wildcards):
    return f"{RAW}/reads/{wildcards.sample}.fastq.gz"


# --- Example A: workflow/rules/alignment.smk (samtools in default) ---
rule alignment_sort_reads:
    input:
        reads=_raw_reads_path,
        reference=config["reference_genome"],
    output:
        # Mark expensive reusable stage artifacts with protected() or temp() as appropriate.
        bam=protected(f"{PROCESSED}/alignment/bams/sample={{sample}}/aligned.bam"),
    log:
        f"{LOGS}/alignment/{{rule}}/sample={{sample}}.log",
    wildcard_constraints:
        sample=r"[A-Za-z0-9_-]+",
    threads: 1
    resources:
        mem_mb=4096,
        runtime=30,
    shell:
        """
        mkdir -p "$(dirname {output.bam})" "$(dirname {log})"
        samtools sort -@ {threads} -o {output.bam} {input.reads} > {log} 2>&1
        """


# --- Example B: workflow/rules/quantification.smk (Polars in default) ---
rule quantification_summarize_counts:
    input:
        bam=alignment_bam(),
    output:
        counts=f"{PROCESSED}/quantification/counts/modality={{modality}}/sample={{sample}}/counts.parquet",
        summary=f"{RESULTS}/quantification/tables/modality={{modality}}/sample={{sample}}/summary.tsv",
    log:
        f"{LOGS}/quantification/{{rule}}/modality={{modality}}/sample={{sample}}.log",
    wildcard_constraints:
        modality=r"[A-Za-z0-9_-]+",
        sample=r"[A-Za-z0-9_-]+",
    params:
        script="workflow/scripts/quantification/summarize_counts.py",
        min_coverage=config["min_coverage"],
    threads: 1
    resources:
        mem_mb=4096,
        runtime=30,
    shell:
        """
        mkdir -p "$(dirname {output.counts})" "$(dirname {output.summary})" "$(dirname {log})"
        export OMP_NUM_THREADS={threads} OPENBLAS_NUM_THREADS={threads} MKL_NUM_THREADS={threads}
        export NUMEXPR_NUM_THREADS={threads} POLARS_MAX_THREADS={threads}
        PYTHONPATH=src python {params.script} \
            --input {input.bam} \
            --modality {wildcards.modality} \
            --sample {wildcards.sample} \
            --min-coverage {params.min_coverage} \
            --output-counts {output.counts} \
            --output-summary {output.summary} \
            > {log} 2>&1
        """
